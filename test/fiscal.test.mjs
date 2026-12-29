import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fiscalNotes,manualFiscalDraft,queueFiscalPayment,queueManualFiscal,registerFiscalNote,saveFiscalRule } from '../fiscal.mjs';

test('uma cobrança recebida aceita uma nota e sai da fila sem duplicar',()=>{
  const db=new DatabaseSync(':memory:');
  for(const file of ['001_auth.sql','002_carteira.sql','003_operacao.sql','014_nfse.sql','018_nfse_manual.sql','019_entrega_nfse.sql']) {
    db.exec(readFileSync(new URL('../db/'+file,import.meta.url),'utf8'));
  }
  const account='production:principal',first='pay_alfa',other='pay_beta';
  db.exec(`INSERT INTO users (id,name,email,password_hash,created_at) VALUES (1,'Operação','op@example.test','hash',0);
    INSERT INTO financial_accounts VALUES ('production:principal','production','principal');
    INSERT INTO customers VALUES ('client','Cliente fiscal','11111111111111');
    INSERT INTO customer_products VALUES ('agreement','client','chat','active');
    INSERT INTO payments (id,financial_account_id,customer_id,external_payer_id,external_id,payment_method,status,amount_cents,due_date,paid_date)
    VALUES ('original','production:principal','client','payer','pay_alfa','PIX','RECEIVED',102366,'2026-11-20','2026-12-01'),
      ('other','production:principal','client','payer','pay_beta','PIX','RECEIVED',100000,'2026-11-20','2026-12-01');`);
  queueFiscalPayment(db,account,first,Date.now());
  assert.equal(db.prepare('SELECT count(*) n FROM fiscal_jobs').get().n,0);
  saveFiscalRule(db,{account,customerId:'client',userId:1,
    form:new URLSearchParams({product:'agreement',active:'1',service:'01.05.01',nbs:'111032200'})});
  queueFiscalPayment(db,account,first,Date.now()+1);
  queueFiscalPayment(db,account,first,Date.now()+2);
  assert.equal(db.prepare('SELECT count(*) n FROM fiscal_jobs').get().n,1);
  const xml=Buffer.from(`<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe Id="NFS${'1'.repeat(50)}">
    <nNFSe>29</nNFSe><cStat>100</cStat><dhProc>2026-12-08T12:00:00-03:00</dhProc><emit><CNPJ>53431027000103</CNPJ></emit>
    <DPS><infDPS><tpAmb>1</tpAmb><dCompet>2026-11-20</dCompet><toma><CNPJ>11111111111111</CNPJ></toma>
    <serv><cServ><cTribNac>010101</cTribNac></cServ></serv><valores><vServPrest><vServ>1000.00</vServ></vServPrest></valores></infDPS></DPS>
    </infNFSe></NFSe>`);
  for(let i=0;i<2;i++) registerFiscalNote(db,{account,externalId:first,xml,origin:'sefin'});
  assert.equal(fiscalNotes(db,account,'client').length,1);
  assert.equal(fiscalNotes(db,account,'client')[0].amount_cents,100000);
  assert.equal(db.prepare('SELECT count(*) AS n FROM fiscal_deliveries').get().n,0);
  for(let i=0;i<2;i++) registerFiscalNote(db,{account,externalId:first,xml,origin:'sefin',deliver:true});
  assert.equal(db.prepare('SELECT count(*) AS n FROM fiscal_deliveries').get().n,1);
  assert.equal(db.prepare('SELECT state FROM fiscal_deliveries').get().state,'pending');
  assert.equal(db.prepare('SELECT state FROM fiscal_jobs').get().state,'authorized');
  assert.throws(()=>registerFiscalNote(db,{account,externalId:other,xml}),/outra cobrança/);
  const row={id:'other',external_id:other,customer_id:'client',customer_name:'Cliente fiscal',external_payer_id:'payer',document:'11111111111111',status:'RECEIVED'};
  const remote={id:other,customer:'payer',status:'RECEIVED',value:1025,originalValue:1000,paymentDate:'2026-12-01'};
  assert.throws(()=>manualFiscalDraft(db,account,{...row,status:'CONFIRMED'},remote),/ainda não foi recebida/);
  const draft=manualFiscalDraft(db,account,row,remote);
  assert.equal(draft.amount,100000);
  assert.equal(draft.service,'');
  for (const [description,product] of [['AtomosGestão - 12/2026','ÁtomosGestão'],['ÁtomosChat · Mensalidade · 2026-12','ÁtomosChat']]) {
    const avulsa=manualFiscalDraft(db,account,row,{...remote,description});
    assert.equal(avulsa.service,'010501');
    assert.equal(avulsa.nbs,'111032200');
    assert.equal(avulsa.description,`${product} · Competência 12/2026 · Cliente fiscal`);
  }
  for (const description of ['Desenvolvimento sob encomenda','ÁtomosChat · Mensalidade e ÁtomosGestão']) {
    const avulsa=manualFiscalDraft(db,account,row,{...remote,description});
    assert.equal(avulsa.service,'');
    assert.equal(avulsa.nbs,'');
    assert.equal(avulsa.description,description);
  }
  const form=new URLSearchParams({competencia:'2026-11-20',servico:'01.05.01',nbs:'111032200',
    descricao:'Licença mensal',valor:'100000',confirmar:'1'});
  assert.throws(()=>queueManualFiscal(db,{account,row,draft,userId:1,form:new URLSearchParams({...Object.fromEntries(form),valor:'102500'})}),/valor original mudou/);
  queueManualFiscal(db,{account,row,draft,userId:1,form});
  assert.throws(()=>queueManualFiscal(db,{account,row,draft,userId:1,form}),/emissão em andamento/);
  const request=db.prepare('SELECT competence,service_code,amount_cents,description FROM fiscal_manual_requests');
  assert.deepEqual({...request.get()},
    {competence:'2026-11-20',service_code:'010501',amount_cents:100000,description:'Licença mensal'});
  db.prepare("UPDATE fiscal_jobs SET state='review' WHERE external_payment_id=?").run(other);
  const standard=manualFiscalDraft(db,account,row,{...remote,description:'ÁtomosChat'});
  form.set('descricao',standard.description);
  queueManualFiscal(db,{account,row,draft:standard,userId:1,form});
  assert.equal(request.get().description,'ÁtomosChat · Competência 11/2026 · Cliente fiscal');
  db.close();
});
