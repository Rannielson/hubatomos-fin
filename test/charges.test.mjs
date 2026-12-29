import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../auth.mjs';
import {boletoPixForLink,chargeFilters,charges,editCharge,recordBoletoOpen,sendChargeEmail} from '../charges.mjs';
import {dashboardChargeFilters,dashboardMetricCharges,getDashboard,storePayment} from '../portfolio.mjs';

const pdf=Buffer.from('%PDF-1.4\n%%EOF');
const pix='00020101021226800014br.gov.bcb.pix6304DEMO';

test('cobranças atualizam o boleto canônico e enviam o link ao destinatário escolhido', async ()=>{
  const dir=mkdtempSync(join(tmpdir(),'hub-charge-test-'));
  process.env.DATABASE_PATH=join(dir,'test.sqlite');
  const db=openDatabase();
  const origin=process.env.APP_ORIGIN;
  process.env.APP_ORIGIN='https://hub.example.test';
  try {
    const account='sandbox:cobrancas';
    db.prepare('INSERT INTO financial_accounts VALUES (?,?,?)').run(account,'sandbox','cobrancas');
    let payment={id:'pay_test',customer:'cus_test',billingType:'BOLETO',status:'PENDING',value:150,
      dueDate:'2026-12-20',bankSlipUrl:'https://www.asaas.com/b/pdf/test?foo=1&bar=2',description:'Atomos Gestão · Mensalidade'};
    storePayment(db,account,payment);
    const provider={
      payment:async()=>payment,
      bankSlipPdf:async()=>pdf,
      pixQrCode:async()=>({payload:pix}),
      updatePayment:async(id,values)=>{
        assert.equal(id,payment.id);
        return payment={...payment,...values};
      }
    };
    const [row]=charges(db,account,payment.id);
    await editCharge(db,account,row,provider,new URLSearchParams({valor:'175,25',vencimento:'2026-12-21',original:'15000|2026-12-20'}));
    const [changed]=charges(db,account,payment.id);
    assert.equal(changed.amount_cents,17525);
    assert.equal(changed.due_date,'2026-12-21');
    await assert.rejects(editCharge(db,account,row,provider,new URLSearchParams({valor:'190',vencimento:'2026-12-22'})),/mudou/);
    const email='financeiro@example.test';
    let token;
    const mail={sendMail:async envelope=>{
      assert.equal(envelope.to,email);
      assert.deepEqual(envelope.from,{name:'Grupo Átomos',address:'financeiro@atomoschat.com.br'});
      assert.ok(envelope.text.includes(payment.bankSlipUrl));
      assert.ok(envelope.text.includes('175,25'));
      assert.match(envelope.html,/Comércio &amp; Serviços &lt;Teste&gt;/);
      assert.match(envelope.html,/175,25/);
      assert.match(envelope.html,/21\/12\/2026/);
      assert.match(envelope.html,/<strong>ÁtomosGestão<\/strong>/);
      assert.match(envelope.text,/Produto: ÁtomosGestão/);
      assert.match(envelope.html,/>Consultar boleto &nbsp;→<\/a>/);
      assert.doesNotMatch(envelope.html,/Asaas/);
      assert.match(envelope.html,/href="https:\/\/www\.asaas\.com\/b\/pdf\/test\?foo=1&amp;bar=2"/);
      assert.match(envelope.html,/src="cid:marca-boleto@atomoschat\.com\.br"/);
      assert.equal(envelope.attachments[0].cid,'marca-boleto@atomoschat.com.br');
      assert.equal(envelope.attachments[0].contentType,'image/png');
      assert.deepEqual(envelope.attachments[1],{filename:'Boleto - vencimento 21-12-2026.pdf',content:pdf,contentType:'application/pdf'});
      token=envelope.html.match(/https:\/\/hub\.example\.test\/boleto\/pix\/([a-zA-Z0-9_-]{32})/)?.[1];
      assert.ok(token);
      assert.doesNotMatch(envelope.html,/\{\{/);
      return {accepted:[email]};
    }};
    await sendChargeEmail(db,account,{...changed,customer_name:'Comércio & Serviços <Teste>'},'enviar-boleto',email,{sendMail:envelope=>{
      const openToken=envelope.html.match(/\/abertura\/([a-f0-9]{48})\.gif/)?.[1];
      assert.ok(openToken);
      recordBoletoOpen(db,openToken);
      return mail.sendMail(envelope);
    }},provider);
    const tracked=charges(db,account,payment.id)[0];
    assert.ok(tracked.open_tracking_sent_at && tracked.boleto_opened_at);
    assert.equal((await boletoPixForLink(db,account,token,provider)).payload,pix);
    assert.equal(await boletoPixForLink(db,'sandbox:wrong',token,provider),null);
    assert.equal(db.prepare('SELECT token_hash FROM boleto_pix_links').get().token_hash.includes(token),false);
    payment={...payment,object:'payment',installment:'parcelamento',status:'RECEIVED',dueDate:'2026-11-21',
      paymentDate:'2026-11-30',creditDate:'2026-12-01'};
    storePayment(db,account,payment);
    const [installment]=charges(db,account,payment.id);
    const query='tipo=parceladas&tipo=assinaturas&situacao=recebida&situacao=confirmada&vencimento_ate=2026-11-21&recebimento_de=2026-11-30';
    assert.equal(chargeFilters(new URLSearchParams(query)).matches(installment),true);
    assert.equal(chargeFilters(new URLSearchParams(query.replace('2026-11-30','2026-12-01'))).matches(installment),false);
    assert.equal(chargeFilters(new URLSearchParams('tipo=avulsas')).matches(installment),false);
    assert.ok(chargeFilters(new URLSearchParams('vencimento_de=2026-12-01&vencimento_ate=2026-11-30')).error);
    storePayment(db,account,{...payment,id:'pay_cash',status:'RECEIVED_IN_CASH',paymentDate:'2026-12-01',creditDate:null},null);
    storePayment(db,account,{...payment,id:'pay_confirmed',status:'CONFIRMED',value:90,paymentDate:'2026-12-02',creditDate:null},null);
    storePayment(db,account,{...payment,id:'pay_due',status:'PENDING',value:120,dueDate:'2026-12-31',paymentDate:null,creditDate:null},null);
    storePayment(db,account,{...payment,id:'pay_late',status:'OVERDUE',value:25,dueDate:'2026-12-01',paymentDate:null,creditDate:null},null);
    const dashboard=getDashboard(db,'2026-12',account).money;
    assert.equal(dashboard.received,17525);
    for (const metric of ['received','pending','overdue','total']) {
      const rows=dashboardMetricCharges(db,account,'2026-12',metric);
      assert.equal(rows.reduce((sum,row)=>sum+row.amount_cents,0),dashboard[metric]);
    }
    assert.equal(dashboardMetricCharges(db,account,'2026-12','received')[0].date,'2026-12-01');
    assert.equal(getDashboard(db,'2026-11',account).money.received,0);
    storePayment(db,account,{...payment,id:'pay_other_method',billingType:'PIX',value:35,clientPaymentDate:'2026-11-29'});
    const params=new URLSearchParams('periodo_de=2026-11-30&periodo_ate=2026-12-02&data_base=pagamento&meio=BOLETO');
    const filters=dashboardChargeFilters(params,'2026-12');
    const paid=getDashboard(db,'2026-12',account,filters).money;
    assert.equal(paid.received,35050);
    assert.equal(paid.confirmed,9000);
    assert.equal(paid.total,44050);
    const totals=dashboardMetricCharges(db,account,'2026-12','total',filters);
    assert.deepEqual(totals.map(row=>row.date),['2026-12-02','2026-12-01','2026-11-30']);
    assert.equal(totals.reduce((total,row)=>total+row.amount_cents,0),paid.total);
    params.set('data_base','vencimento');
    const due=dashboardChargeFilters(params,'2026-12');
    const dueRows=dashboardMetricCharges(db,account,'2026-12','total',due);
    assert.deepEqual(dueRows.map(row=>[row.external_id,row.date]),[['pay_late','2026-12-01']]);
    assert.equal(getDashboard(db,'2026-12',account,due).money.total,2500);
    assert.ok(dashboardChargeFilters(new URLSearchParams('periodo_de=2026-12-01'),'2026-12').error);
    await assert.rejects(sendChargeEmail(db,account,changed,'enviar-boleto',email,mail,provider),/não está disponível/);
    await assert.rejects(boletoPixForLink(db,account,token,provider),/não está disponível/);
  } finally {
    if (origin===undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN=origin;
    db.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

test('lote evita reenvio, pula pagamento confirmado após revisão e usa o contato de cada boleto',async ()=>{
  const dir=mkdtempSync(join(tmpdir(),'hub-boleto-batch-'));
  process.env.DATABASE_PATH=join(dir,'test.sqlite');
  const db=openDatabase();
  try {
    const {boletoBatch,confirmBoletoBatch,prepareBoletoBatch,runBoletoBatchItem}=await import('../boleto-batch.mjs');
    const account='sandbox:lote';
    db.prepare('INSERT INTO financial_accounts VALUES (?,?,?)').run(account,'sandbox','lote');
    db.prepare('INSERT INTO users (id,name,email,password_hash,created_at) VALUES (?,?,?,?,?)')
      .run(1,'Operador','operador@example.test','hash',1);
    const rows=[
      ['pay_reminder','cus_reminder','PENDING','2099-01-01','lembrete@example.test'],
      ['pay_overdue','cus_overdue','OVERDUE','2020-01-01','cobranca@example.test'],
      ['pay_paid','cus_paid','PENDING','2099-01-02','pago@example.test'],
      ['pay_missing','cus_missing','OVERDUE','2020-01-04',''],
    ];
    const remote=new Map();
    for (const [id,customer,status,dueDate,email] of rows) {
      db.prepare("INSERT INTO customer_sources (source,source_account,external_id,display_name,synchronized_at) VALUES ('asaas',?,?,?,1)")
        .run(account,customer,customer);
      db.prepare("INSERT INTO customer_source_profiles VALUES ('asaas',?,?,?)").run(account,customer,JSON.stringify({email}));
      const payment={id,customer,status,dueDate,billingType:'BOLETO',value:100,bankSlipUrl:'https://www.asaas.com/b/pdf/'+id};
      storePayment(db,account,payment);
      remote.set(id,payment);
    }
    const id=prepareBoletoBatch(db,{account,userId:1,rows:charges(db,account),listUrl:'/cobrancas'});
    assert.equal(boletoBatch(db,account,2,id),undefined);
    assert.equal(boletoBatch(db,account,1,id).items.filter(row=>row.state==='ready').length,3);
    confirmBoletoBatch(db,{account,userId:1,id});
    confirmBoletoBatch(db,{account,userId:1,id});
    remote.set('pay_paid',{...remote.get('pay_paid'),status:'RECEIVED'});
    const sent=[];
    const mail={sendMail:async message=>{sent.push(message);return {accepted:[message.to]};}};
    const provider={payment:async paymentId=>remote.get(paymentId),bankSlipPdf:async()=>pdf};
    for(let i=0;i<5;i++) await runBoletoBatchItem(db,account,provider,mail);
    assert.deepEqual(sent.map(message=>[message.subject,message.to]),[
      ['Seu boleto está vencido','cobranca@example.test'],
      ['Lembrete de vencimento do seu boleto','lembrete@example.test'],
    ]);
    assert.deepEqual(boletoBatch(db,account,1,id).items.map(row=>row.state),['sent','blocked','sent','skipped']);
  } finally {
    db.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
