import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { closingPlan, individualClosingSignature, prepareMonthly, refreshClosing } from '../closing.mjs';
import { billingDueDate,currentPeriod,dashboardChargesOn,getDashboard,storePayment,timestamp,today } from '../portfolio.mjs';
import { closingBatchFor,closingInterval,queueClosingBatch,runNextClosingItem } from '../closing-queue.mjs';
import { closingReview, payerCandidates, resolveClosingReview } from '../closing-review.mjs';
import { profileBoletoFields, stageProfileBoleto } from '../customer-ops.mjs';
import { saveAsaasRegistration } from '../asaas-client.mjs';
import { ProviderError } from '../providers.mjs';
import { cashFlow,dashboardPayables,incomeStatement,manageExpense,payable } from '../finance.mjs';

const account = 'sandbox:teste';
const period = currentPeriod();
const payment = body => ({...body,id:'pay_'+body.externalReference,status:'PENDING'});

async function executeBatch(db,args) {
  let now = timestamp();
  const id = queueClosingBatch(db,{...args,now});
  while (await runNextClosingItem(db,{account,provider:args.provider,clock:()=>now})) now += closingInterval;
  return id;
}

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const file of ['001_auth.sql','002_carteira.sql','003_operacao.sql','005_fila_fechamento.sql','006_cadastro_pagador.sql','008_pagador_por_produto.sql','009_boletos_manuais.sql', '010_perfis_clientes.sql', '011_start_automatico.sql', '012_financeiro.sql','022_datas_regua_cobranca.sql', '014_nfse.sql', '015_pagamentos_despesas.sql']) {
    db.exec(readFileSync(new URL('../db/'+file,import.meta.url),'utf8'));
  }
  db.exec(`
    INSERT INTO users VALUES (1,'Teste','teste@example.com','teste',1,1);
    INSERT INTO customers VALUES ('unique-client','Cliente teste','12345678901');
    INSERT INTO financial_accounts VALUES ('sandbox:teste','sandbox','teste');
    INSERT INTO customer_sources VALUES ('asaas','sandbox:teste','cus_test','unique-client','Pagador','active',NULL,1);
    INSERT INTO customer_products VALUES ('cp','unique-client','chat','active');
    INSERT INTO product_terms VALUES ('cp','Plano',7000,2000,31,NULL,1);
  `);
  prepareMonthly(db,period);
  return db;
}

test('mensalidade é única e confirmação repetida não emite outro boleto', async () => {
  const db = fixture();
  prepareMonthly(db,period);
  const plan = closingPlan(db,period,account);
  assert.equal(plan.ready.length,1);
  let creates = 0;
  const provider = {
    payments:async () => [],
    create:async body => {
      creates++;
      assert.match(body.externalReference,/^carteira:/);
      assert.equal(body.customer,'cus_test');
      assert.equal(body.billingType,'BOLETO');
      assert.match(body.description,/ÁtomosChat · Mensalidade/);
      return payment(body);
    },
  };
  const args = {period,account,signature:plan.signature,userId:1,provider};
  const batch = await executeBatch(db,args);
  assert.throws(()=>queueClosingBatch(db,args),/lista de emissão mudou/);
  assert.equal(creates,1);
  assert.equal(db.prepare('SELECT issued FROM issued_batches WHERE id=?').get(batch).issued,1);
  assert.equal(closingPlan(db,period,account).items[0].state,'issued');
});

test('boleto preexistente encontrado no Asaas é importado para conciliação, sem nova emissão', async () => {
  const db = fixture();
  const provider = {
    payments:async () => [{id:'pay_legado',customer:'cus_test',billingType:'BOLETO',status:'RECEIVED',dueDate:today(),value:70}],
    create:async () => assert.fail('Não deve criar boleto'),
  };
  const signature = closingPlan(db,period,account).signature;
  const batch = await executeBatch(db,{period,account,signature,userId:1,provider});
  assert.equal(db.prepare('SELECT review FROM issued_batches WHERE id=?').get(batch).review,1);
  assert.equal(closingPlan(db,period,account).items[0].state,'blocked');
  assert.equal(db.prepare('SELECT external_id FROM payments').get().external_id,'pay_legado');
});

test('resposta incerta bloqueia novas tentativas até conciliação', async () => {
  const db = fixture();
  const provider = {payments:async ()=>[],create:async ()=>{ throw new Error('transporte interrompido'); }};
  const signature = closingPlan(db,period,account).signature;
  await executeBatch(db,{period,account,signature,userId:1,provider});
  assert.equal(db.prepare('SELECT state FROM issue_attempts').get().state,'unknown');
  assert.match(closingPlan(db,period,account).items[0].reason,/conciliação/);
  assert.throws(()=>queueClosingBatch(db,{period,account,signature,userId:1,provider}),/lista de emissão mudou/);
});

test('vigência de produto suspenso impede emitir uma mensalidade já preparada', () => {
  const db = fixture();
  db.prepare("UPDATE customer_products SET status='suspended' WHERE id='cp'").run();
  assert.equal(closingPlan(db,period,account).items[0].state,'blocked');
});


test('prévia consulta o Asaas e exclui somente o produto e tipo já cobrados, inclusive pagos', async () => {
  const db = fixture();
  db.exec(`
    INSERT INTO customer_products VALUES ('gestao','unique-client','gestao','active');
    INSERT INTO product_terms VALUES ('gestao','Gestão',9500,0,31,NULL,1);
  `);
  const [year,month] = period.split('-').map(Number);
  const last = new Date(Date.UTC(year,month,0)).getUTCDate();
  const due = period+'-'+last;
  let checked;
  const provider = {
    payments:async filters=>{
      checked = filters;
      return [{id:'legacy_chat',customer:'cus_test',status:'RECEIVED',billingType:'BOLETO',dueDate:due,
        value:73,description:'ÁtomosChat · Mensalidade'}];
    },
    create:async ()=>assert.fail('A prévia não emite boletos'),
  };
  await refreshClosing(db,period,account,provider);
  assert.deepEqual(checked,{billingType:'BOLETO','dueDate[ge]':period+'-01','dueDate[le]':due});
  const plan = closingPlan(db,period,account);
  const billed = plan.items.find(row=>row.product_id==='chat');
  assert.equal(billed.state,'issued');
  assert.equal(billed.amount_cents,7300);
  assert.equal(billed.payment_status,'RECEIVED');
  assert.deepEqual(plan.ready.map(row=>row.product_id),['gestao']);
});

test('boleto de Start que chega depois da prévia impede apenas o Start do lote', async () => {
  const db = fixture();
  const row = closingPlan(db,period,account).ready[0];
  db.prepare("INSERT INTO receivables VALUES ('start-test',?,'cp',NULL,'setup',?,?,2000)").run(row.customer_id,period,row.due_date);
  const signature = closingPlan(db,period,account).signature;
  const emitted = [];
  const provider = {
    payments:async ()=>[{id:'legacy_start',customer:'cus_test',status:'PENDING',billingType:'BOLETO',dueDate:row.due_date,
      value:20,description:'Start ÁtomosChat'}],
    create:async body=>{emitted.push(body);return payment(body);},
  };
  await executeBatch(db,{period,account,signature,userId:1,provider});
  assert.equal(emitted.length,1);
  assert.match(emitted[0].description,/Mensalidade/);
});


test('confirmação retorna sem emitir, lote é único e próximo boleto aguarda 5 segundos', async () => {
  const db = fixture();
  db.exec(`
    INSERT INTO customer_products VALUES ('cp2','unique-client','gestao','active');
    INSERT INTO product_terms VALUES ('cp2','Plano Gestão',9000,0,31,NULL,1);
  `);
  prepareMonthly(db,period);
  let now = timestamp();
  const issuedAt = [];
  const provider = {payments:async()=>[],create:async body=>{issuedAt.push(now);return payment(body);}};
  const input = {period,account,signature:closingPlan(db,period,account).signature,userId:1,provider,now};
  const batch = queueClosingBatch(db,input);
  assert.equal(queueClosingBatch(db,input),batch);
  assert.equal(issuedAt.length,0);
  const process = ()=>runNextClosingItem(db,{account,provider,clock:()=>now});
  assert.ok(await process());
  now += 4999;
  assert.equal(await process(),false);
  now += 1;
  assert.ok(await process());
  assert.equal(issuedAt[1]-issuedAt[0],5000);
  assert.equal(db.prepare('SELECT issued FROM issued_batches WHERE id=?').get(batch).issued,2);
});

test('emissão individual protege a cobrança revisada e deixa os demais boletos para o lote', async () => {
  const db = fixture();
  db.exec(`
    INSERT INTO customer_products VALUES ('cp2','unique-client','gestao','active');
    INSERT INTO product_terms VALUES ('cp2','Plano Gestão',9000,0,31,NULL,1);
  `);
  prepareMonthly(db,period);
  const plan = closingPlan(db,period,account);
  const selected = plan.ready.find(row=>row.product_id==='gestao');
  const other = plan.ready.find(row=>row.id!==selected.id);
  const now = timestamp();
  const url = 'https://www.asaas.com/b/individual-teste';
  const created = [];
  const provider = {payments:async()=>[],create:async body=>{
    created.push(body);
    return {...payment(body),bankSlipUrl:url};
  }};
  const args = {period,account,userId:1,provider,now};
  const request = {...args,receivableId:selected.id,signature:individualClosingSignature(period,account,selected)};
  assert.throws(()=>queueClosingBatch(db,{...request,receivableId:other.id}),/A cobrança mudou/);
  const changeAmount = db.prepare('UPDATE receivables SET amount_cents=? WHERE id=?');
  changeAmount.run(selected.amount_cents+100,selected.id);
  assert.throws(()=>queueClosingBatch(db,request),/A cobrança mudou/);
  changeAmount.run(selected.amount_cents,selected.id);
  const id = queueClosingBatch(db,request);
  assert.equal(queueClosingBatch(db,request),id);
  assert.throws(()=>queueClosingBatch(db,{...args,signature:plan.signature}),/em andamento/);
  assert.deepEqual(created,[]);
  await runNextClosingItem(db,{account,provider,clock:()=>now});
  assert.equal(created.length,1);
  assert.equal(created[0].externalReference,'carteira:'+selected.id);
  const result = closingBatchFor(db,{account,userId:1,id});
  assert.equal(result.individual,true);
  assert.equal(result.planned,1);
  assert.equal(result.rows[0].bank_slip_url,url);
  assert.deepEqual(closingPlan(db,period,account).ready.map(row=>row.id),[other.id]);
  assert.throws(()=>queueClosingBatch(db,request),/já foi processada/);
});

test('o lote aguarda o limite informado pelo Asaas e tenta o mesmo item novamente', async () => {
  const db = fixture();
  let now = timestamp();
  let creations = 0;
  const provider = {payments:async()=>[],create:async body=>{
    if (++creations===1) throw new ProviderError('Asaas',429,42);
    return payment(body);
  }};
  const id = queueClosingBatch(db,{period,account,signature:closingPlan(db,period,account).signature,userId:1,provider,now});
  const process = ()=>runNextClosingItem(db,{account,provider,clock:()=>now});
  assert.ok(await process());
  now += 41000;
  assert.equal(await process(),false);
  now += 1000;
  assert.ok(await process());
  assert.equal(db.prepare('SELECT issued FROM issued_batches WHERE id=?').get(id).issued,1);
});

test('depois de reiniciar, recupera boleto já emitido pela referência sem criar outro', async () => {
  const db = fixture();
  const plan = closingPlan(db,period,account);
  const row = plan.ready[0];
  const now = timestamp();
  const ref = 'carteira:'+row.id;
  const provider = {
    payments:async()=>[payment({customer:row.payer_id,billingType:'BOLETO',externalReference:ref,dueDate:row.due_date,value:row.amount_cents/100})],
    create:async()=>assert.fail('A recuperação não reemite boletos'),
  };
  const id = queueClosingBatch(db,{period,account,signature:plan.signature,userId:1,provider,now});
  db.prepare("UPDATE closing_batch_queue SET lease_token='interrupted',lease_until=? WHERE batch_id=?").run(now,id);
  db.prepare("INSERT INTO issue_attempts VALUES (?,?,?,?,'sending',?,1)").run(row.id,account,row.payer_id,ref,now);
  assert.ok(await runNextClosingItem(db,{account,provider,clock:()=>now}));
  assert.equal(db.prepare('SELECT issued FROM issued_batches WHERE id=?').get(id).issued,1);
  assert.equal(db.prepare('SELECT state FROM issue_attempts WHERE receivable_id=?').get(row.id).state,'done');
});

test('a revisão vincula um pagador existente e traz o boleto antes de liberar a emissão', async () => {
  const db = fixture();
  db.prepare("DELETE FROM customer_sources WHERE source='asaas'").run();
  const plan = closingPlan(db,period,account);
  const review = closingReview(db,plan,account,'item:'+plan.items[0].id);
  const provider = {
    customers: async () => [{id:'cus_test',name:'Cliente teste',cpfCnpj:'12345678901'}],
    payments: async () => [{id:'pay_tmp',customer:'cus_test',billingType:'BOLETO',status:'PENDING',
      value:72,dueDate:plan.items[0].due_date}],
  };
  const form = new URLSearchParams({action:'payer',payer:'cus_test'});
  await resolveClosingReview(db,{period,account,provider,review,form});
  const blocked = closingPlan(db,period,account);
  assert.equal(blocked.ready.length,0);
  const reconciliation = closingReview(db,blocked,account,'item:'+blocked.items[0].id);
  const result = new URLSearchParams({action:'classify',payment:reconciliation.payments[0].id,product:'cp',type:'monthly'});
  await assert.rejects(resolveClosingReview(db,{period,account,review:reconciliation,form:result}),/valor diverge/);
  result.set('allow_amount_difference','yes');
  await resolveClosingReview(db,{period,account,review:reconciliation,form:result});
  const updated = closingPlan(db,period,account);
  assert.equal(updated.ready.length,0);
  assert.equal(updated.items[0].state,'issued');
  assert.equal(updated.items[0].amount_cents,7200);
});

test('cadastro com resposta incerta impede uma nova criação do mesmo pagador', async () => {
  const db = fixture();
  db.prepare("DELETE FROM customer_sources WHERE source='asaas'").run();
  const plan = closingPlan(db,period,account);
  const review = closingReview(db,plan,account,'item:'+plan.items[0].id);
  let creations = 0;
  const provider = {customers:async()=>[],createCustomer:async()=>{creations++; throw new Error('conexão interrompida');}};
  const args = {period,account,provider,review,form:new URLSearchParams({action:'payer-create'})};
  await assert.rejects(resolveClosingReview(db,args),/Não foi possível confirmar/);
  await assert.rejects(resolveClosingReview(db,args),/Já há uma solicitação/);
  assert.equal(creations,1);
});

test('busca exibe pagador de outro cliente sem permitir transferir o vínculo', async () => {
  const db = fixture();
  db.exec(`
    INSERT INTO customers VALUES ('other-client','Administradora Demo','12345678000112');
    UPDATE customer_sources SET customer_id='other-client' WHERE external_id='cus_test';
  `);
  const plan = closingPlan(db,period,account);
  const review = closingReview(db,plan,account,'item:'+plan.items[0].id);
  const query = '12345678000112';
  const provider = {customers:async()=>[{id:'cus_test',name:'Administradora Demo',company:'Empresa Demo',cpfCnpj:query}]};
  const [candidate] = await payerCandidates(db,review,account,provider,query);
  assert.equal(candidate.company,'Empresa Demo');
  assert.match(candidate.blockedReason,/Administradora Demo/);
  const form = new URLSearchParams({action:'payer',payer:candidate.id,q:query});
  await assert.rejects(resolveClosingReview(db,{period,account,provider,review,form}),/Já vinculado/);
  assert.equal(db.prepare("SELECT customer_id FROM customer_sources WHERE external_id='cus_test'").get().customer_id,'other-client');
});

test('pagador por produto preserva o titular e detecta boleto existente do pagador designado', async () => {
  const db = fixture();
  db.exec(`
    INSERT INTO customers VALUES ('billing-agent','Pagador de teste','12345678000112');
    INSERT INTO customer_sources VALUES ('asaas','sandbox:teste','cus_agent','billing-agent','Pagador de teste','active',NULL,1);
    INSERT INTO customer_products VALUES ('cp2','unique-client','gestao','active');
    INSERT INTO product_terms VALUES ('cp2','Gestão',9000,0,31,NULL,1);
    INSERT INTO product_billing_payers VALUES ('cp','sandbox:teste','cus_agent',1,1);
  `);
  prepareMonthly(db,period);
  const plan = closingPlan(db,period,account);
  const row = plan.ready.find(item=>item.product_id==='chat');
  assert.equal(row.payer_id,'cus_agent');
  assert.equal(plan.ready.find(item=>item.product_id==='gestao').payer_id,'cus_test');
  const provider = {payments:async({customer})=>customer==='cus_agent' ? [{
    id:'pay_existing_agent',customer,billingType:'BOLETO',value:70,status:'PENDING',dueDate:row.due_date,
    description:'ÁtomosChat · Mensalidade',
  }] : [],create:async()=>assert.fail('Já existe boleto no pagador designado')};
  const id = await executeBatch(db,{period,account,userId:1,provider,receivableId:row.id,
    signature:individualClosingSignature(period,account,row)});
  assert.equal(closingBatchFor(db,{account,userId:1,id}).review,1);
  assert.equal(db.prepare("SELECT customer_id FROM payments WHERE external_id='pay_existing_agent'").get().customer_id,'billing-agent');
  assert.equal(closingPlan(db,period,account).items.find(item=>item.id===row.id).state,'issued');
});

test('cobrança emitida com pagador designado fica no histórico do contratante', async () => {
  const db = fixture();
  db.exec(`
    INSERT INTO customers VALUES ('billing-agent','Pagador de teste','12345678000112');
    INSERT INTO customer_sources VALUES ('asaas','sandbox:teste','cus_agent','billing-agent','Pagador de teste','active',NULL,1);
    INSERT INTO product_billing_payers VALUES ('cp','sandbox:teste','cus_agent',1,1);
  `);
  let issued;
  const provider = {payments:async()=>[],create:async body=>{
    assert.equal(body.customer,'cus_agent');
    issued = payment(body);
    storePayment(db,account,issued,'billing-agent');
    return issued;
  }};
  const signature = closingPlan(db,period,account).signature;
  await executeBatch(db,{period,account,signature,userId:1,provider});
  storePayment(db,account,issued,'billing-agent');
  const result = db.prepare('SELECT customer_id,external_payer_id FROM payments').get();
  assert.equal(result.customer_id,'unique-client');
  assert.equal(result.external_payer_id,'cus_agent');
  assert.equal(db.prepare('SELECT customer_id FROM payment_items').get().customer_id,'unique-client');
});

test('cadastro de origem reutiliza o pagador do Asaas sem criar duplicata', async () => {
  const db = fixture();
  const origin = {id:'gestao-nova',name:'Cliente teste',status:'active'};
  const fields = {name:origin.name,cpfCnpj:'12345678901',email:'financeiro@example.com'};
  const provider = {customers:async()=>[{id:'cus_test',name:'Cliente teste',cpfCnpj:fields.cpfCnpj}],
    createCustomer:async()=>assert.fail('O cadastro já existe no Asaas')};
  const args = {source:'atomos_gestao',origin,fields,account,provider};
  await assert.rejects(saveAsaasRegistration(db,{...args,action:'create'}),/situação do cadastro mudou/);
  const id = await saveAsaasRegistration(db,{...args,action:'link',payerId:'cus_test'});
  assert.equal(id,'unique-client');
  assert.equal(db.prepare("SELECT customer_id FROM customer_sources WHERE external_id='gestao-nova'").get().customer_id,id);
  assert.equal(db.prepare("SELECT count(*) AS total FROM customers").get().total,1);
});

test('boleto do perfil preserva o valor manual durante a simulação e bloqueia uma segunda emissão', async () => {
  const db = fixture();
  const form = new URLSearchParams({product:'cp',type:'monthly',amount:'89,90',due:billingDueDate(period,31)});
  const selected = profileBoletoFields(db,'unique-client',form);
  const amountBefore = db.prepare('SELECT amount_cents FROM receivables').get().amount_cents;
  assert.equal(amountBefore,7000);
  const provider = {payments:async()=>[],create:async body=>{
    assert.equal(body.value,89.9);
    return payment(body);
  }};
  await executeBatch(db,{period,account,userId:1,provider,prepareReceivable:()=>{
    const id = stageProfileBoleto(db,selected);
    return id;
  }});
  prepareMonthly(db,period);
  assert.equal(closingPlan(db,period,account).items[0].state,'issued');
  assert.equal(db.prepare('SELECT amount_cents FROM receivables').get().amount_cents,8990);
  assert.equal(db.prepare('SELECT monthly_cents FROM product_terms').get().monthly_cents,7000);
  assert.throws(()=>queueClosingBatch(db,{period,account,userId:1,provider,
    prepareReceivable:()=>stageProfileBoleto(db,selected)}),/Já existe um boleto vinculado/);
});

test('primeiro Start do perfil pode ser emitido sem contrato e não é duplicado ao registrar o contrato', async () => {
  const db = fixture();
  const due = billingDueDate(period,31);
  const form = new URLSearchParams({product:'cp',type:'setup',amount:'20',due});
  const first = profileBoletoFields(db,'unique-client',form);
  assert.equal(first.contractId,null);
  let creates = 0;
  const provider = {payments:async()=>[],create:async body=>{
    creates++;
    assert.equal(body.value,20);
    assert.match(body.description,/ÁtomosChat · Start/);
    return payment(body);
  }};
  await executeBatch(db,{period,account,userId:1,provider,prepareReceivable:()=>stageProfileBoleto(db,first)});
  const submit = fields => queueClosingBatch(db,{period,account,userId:1,provider,
    prepareReceivable:()=>stageProfileBoleto(db,fields)});
  assert.throws(()=>submit(first),/Já existe um boleto vinculado/);
  db.prepare('INSERT INTO contracts (id,customer_product_id,start_date) VALUES (?,?,?)').run('first-contract','cp',due);
  const withContract = profileBoletoFields(db,'unique-client',form);
  assert.equal(withContract.contractId,'first-contract');
  assert.throws(()=>submit(withContract),/Já existe um boleto vinculado/);
  assert.equal(creates,1);
});

test('detalhe diário lista uma vez a cobrança de dois produtos e confere com o gráfico', () => {
  const db = fixture();
  const due = billingDueDate(period,31);
  db.exec(`
    INSERT INTO customer_products VALUES ('cp2','unique-client','gestao','active');
    INSERT INTO product_terms VALUES ('cp2','Plano',9000,0,31,NULL,1);
  `);
  prepareMonthly(db,period);
  const id = storePayment(db,account,{id:'pay_combined',customer:'cus_test',billingType:'BOLETO',
    status:'PENDING',value:160,dueDate:due},'unique-client');
  db.prepare('INSERT INTO payment_items SELECT ?,customer_id,id,NULL FROM receivables WHERE billing_period=?').run(id,period);
  storePayment(db,account,{id:'pay_refunded',customer:'cus_test',billingType:'BOLETO',
    status:'REFUNDED',value:90,dueDate:due},'unique-client');
  const [row,...others] = dashboardChargesOn(db,account,due);
  assert.equal(others.length,0);
  assert.deepEqual([...row.products],['ÁtomosChat','ÁtomosGestão']);
  assert.equal(row.amount_cents,getDashboard(db,period,account).daily[0].amount);
  assert.deepEqual(dashboardChargesOn(db,'sandbox:outra',due),[]);
  const {comparison}=incomeStatement(db,account,period,3);
  const chat=comparison.find(item=>item.product_id==='chat');
  const gestao=comparison.find(item=>item.product_id==='gestao');
  assert.deepEqual(chat.months.get(period),{revenue:7000,expenses:0});
  assert.deepEqual(gestao.months.get(period),{revenue:9000,expenses:0});
  assert.equal(chat.charges.size,1);
  assert.equal(gestao.charges.size,1);
});

test('fluxo separa crédito confirmado de vencidos e a DRE usa a competência da despesa', () => {
  const db=fixture();
  const month='2026-12';
  const group={account,environment:'sandbox',userId:1};
  const expense=new URLSearchParams({action:'new',supplier:'Fornecedor',description:'Hospedagem',
    category:'Infraestrutura',amount:'40',competence:month,due:month+'-01',center:'produto-chat'});
  manageExpense(db,{...group,form:expense});
  for (const [id,state,date,value,details] of [
    ['pending','PENDING',month+'-10',200,{}],
    ['overdue','PENDING',month+'-01',100,{}],
    ['confirmed','CONFIRMED',month+'-01',80,{estimatedCreditDate:month+'-05',netValue:79}],
    ['received','RECEIVED','2026-11-25',50,{creditDate:month+'-02',paymentDate:'2026-11-30',netValue:49}],
  ]) storePayment(db,account,{id,status:state,customer:'cus_test',billingType:'BOLETO',value,dueDate:date,...details},'unique-client');
  db.prepare(`
    INSERT INTO fiscal_notes
    SELECT ?,financial_account_id,id,'29','2026-11-30','2026-12-02','010501',5000,'demo','XML','PDF',1
    FROM payments WHERE financial_account_id=? AND external_id='received'
  `).run('1'.repeat(50),account);
  const flow=cashFlow(db,account,month,month+'-02',undefined,month+'-02');
  assert.deepEqual(flow.receipts.filter(row=>row.note_key).map(row=>[row.external_id,row.note_number,row.note_has_pdf]),
    [['received','29',1]]);
  assert.equal(flow.totals.overdue,4000);
  assert.equal(flow.totals.overdueReceipts,10000);
  assert.equal(flow.dates[1].net,900);
  assert.equal(flow.monthly.incoming,27900);
  assert.equal(flow.net,28800);
  assert.equal(flow.details.day.net,900);
  assert.deepEqual(flow.details.entries.map(({row,kind,amount})=>[row.external_id,kind,amount]),
    [['received','received',4900]]);
  assert.deepEqual(flow.details.exits.map(({row,kind,amount,carried})=>[row.description,kind,amount,carried]),
    [['Hospedagem','outgoing',4000,true]]);
  const forecast=cashFlow(db,account,month,month+'-02',undefined,month+'-05').details;
  assert.deepEqual(forecast.entries.map(({row,kind,amount})=>[row.external_id,kind,amount]),
    [['confirmed','incoming',7900]]);
  const dre=incomeStatement(db,account,month,3);
  assert.equal(dre.current.revenue,38000);
  assert.equal(dre.current.expenses,4000);
  assert.equal(dre.categories[0].total,4000);
  assert.deepEqual(dre.comparison.find(item=>item.product_id==='chat').months.get(month),{revenue:0,expenses:4000});
  manageExpense(db,{...group,form:new URLSearchParams({...Object.fromEntries(expense),due:'2026-11-30',amount:'20'})});
  const summary=dashboardPayables(db,account,month,month+'-02');
  assert.equal(summary.money.late,6000);
  assert.equal(summary.money['payable-total'],summary.rows.reduce((sum,row)=>sum+row.amount_cents,0));
  assert.equal(dashboardPayables(db,account,'2026-11',month+'-02').money.late,2000);
});

test('liquidação guarda conta e observação uma vez e a reabertura limpa os dados da baixa', () => {
  const db=fixture();
  const group={account,environment:'sandbox',userId:1};
  const date=today();
  const submit=fields=>manageExpense(db,{...group,form:new URLSearchParams(fields)});
  const id=submit({action:'new',supplier:'Fornecedor',description:'Hospedagem',category:'Infraestrutura',
    amount:'40',competence:date.slice(0,7),due:date,center:'produto-chat'});
  const request={action:'paid',id,paid:date,observation:'Transferência conferida'};
  assert.throws(()=>submit(request),/conta usada no pagamento/);
  assert.equal(payable(db,account,id).paid_date,null);
  submit({...request,payment_account:'Asaas'});
  assert.throws(()=>submit({...request,payment_account:'Banco alternativo'}),/já foi baixada/);
  const paid=payable(db,account,id);
  assert.deepEqual([paid.paid_date,paid.payment_account,paid.observation],[date,'Asaas','Transferência conferida']);
  submit({action:'reopen',id});
  const reopened=payable(db,account,id);
  assert.deepEqual([reopened.paid_date,reopened.payment_account,reopened.observation],[null,null,null]);
});
