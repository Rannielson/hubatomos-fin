import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { receiveAsaasWebhook } from '../asaas-webhook.mjs';
import { trackPaymentLookups } from '../payment-observations.mjs';
import { refreshFinanceReceipts } from '../finance.mjs';
import { changeCustomerFinancialSituation,changeCustomerSituation,matchesCustomerFilter } from '../customer-situation.mjs';
import { closingPlan,prepareMonthly,reviewTermsList } from '../closing.mjs';
import { currentPeriod,getDashboard,storePayment,today } from '../portfolio.mjs';

const period = currentPeriod();
const account = 'sandbox:teste';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const file of ['001_auth.sql','002_carteira.sql','003_operacao.sql','007_eventos_asaas.sql','008_pagador_por_produto.sql','009_boletos_manuais.sql', '012_financeiro.sql','022_datas_regua_cobranca.sql','014_nfse.sql','024_payment_reconciliation.sql','025_customer_asaas_situations.sql','026_customer_financial_situations.sql']) {
    db.exec(readFileSync(new URL('../db/'+file,import.meta.url),'utf8'));
  }
  db.exec(`
    INSERT INTO users VALUES (1,'Teste','teste@example.com','teste',1,1);
    INSERT INTO customers VALUES ('client','Cliente teste',NULL);
    INSERT INTO products VALUES ('test','Produto teste');
    INSERT INTO customer_products VALUES ('product','client','test','active');
    INSERT INTO product_terms VALUES ('product','Plano',8000,15000,31,NULL,1);
    INSERT INTO financial_accounts VALUES ('sandbox:teste','sandbox','teste');
    INSERT INTO customer_sources VALUES ('asaas','sandbox:teste','cus_test','client','Cliente teste','active',NULL,1);
  `);
  return db;
}

const state = db => db.prepare('SELECT situation,allows_billing FROM customer_effective_situations').get().situation;

test('inadimplência começa no dia seguinte e a suspensão ocorre 15 dias depois', () => {
  const db=fixture();
  db.prepare(`
    INSERT INTO payments (id,financial_account_id,customer_id,external_payer_id,payment_method,status,amount_cents,due_date)
    VALUES ('payment',?,'client','cus_test','BOLETO','PENDING',8000,?)
  `).run(account,today());
  db.prepare("INSERT INTO receivables VALUES ('r','client','product',NULL,'monthly',?,?,8000)").run(period,today());
  db.exec("INSERT INTO payment_items VALUES ('payment','client','r',NULL)");
  assert.equal(state(db),'active');
  const update = db.prepare("UPDATE payments SET due_date=date('now','-3 hours',?)");
  update.run('-1 day');
  assert.equal(state(db),'delinquent');
  update.run('-15 days');
  assert.equal(state(db),'delinquent');
  update.run('-16 days');
  assert.equal(state(db),'suspended');
  assert.equal(getDashboard(db,period,account).active,0);
  db.exec("UPDATE payments SET status='RECEIVED' WHERE id='payment'");
  assert.equal(state(db),'active');
});

test('cancelamento exige motivo e data, mantém histórico e impede nova cobrança', () => {
  const db=fixture();
  prepareMonthly(db,period);
  assert.equal(closingPlan(db,period,account).ready.length,1);
  const form = new URLSearchParams({customer:'client',situation:'cancelled',date:today(),reason:' '});
  assert.throws(()=>changeCustomerSituation(db,form,1),/motivo/);
  form.set('reason','Encerramento a pedido do cliente.');
  changeCustomerSituation(db,form,1);
  assert.equal(state(db),'cancelled');
  assert.equal(reviewTermsList(db).length,0);
  assert.equal(closingPlan(db,period,account).ready.length,0);
  assert.equal(db.prepare('SELECT cancellation_reason FROM customer_situation_changes').get().cancellation_reason,form.get('reason'));
  form.set('situation','active');
  changeCustomerSituation(db,form,1);
  assert.equal(state(db),'active');
  assert.equal(db.prepare('SELECT count(*) AS total FROM customer_situation_changes').get().total,2);
});


test('webhook, API e conciliação atualizam a carteira com base nas cobranças em aberto',async()=>{
  const db=fixture();
  const dueDate=db.prepare("SELECT date('now','-3 hours','-2 days') AS due").get().due;
  const first={id:'pay_first',customer:'cus_test',billingType:'BOLETO',status:'OVERDUE',value:80,dueDate};
  const second={...first,id:'pay_second'};
  const confirmed={status:'CONFIRMED',paymentDate:today()};
  const remote=new Map([[first.id,first],[second.id,second]]);
  const api={payment:async id=>remote.get(id),payments:async()=>Array.from(remote.values())};
  db.exec("INSERT INTO customer_sources VALUES ('atomos_chat','','chat_test','client','Cliente teste','active','delinquent',1)");
  assert.equal(state(db),'delinquent');
  for (const payment of remote.values()) storePayment(db,account,payment,'client');
  assert.equal(state(db),'delinquent');

  remote.set(first.id,{...first,...confirmed});
  const secret='a'.repeat(32);
  const event={id:'evt_confirmado',event:'PAYMENT_CONFIRMED',payment:{id:first.id,status:confirmed.status}};
  const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(event))]),{
    method:'POST',headers:{'content-type':'application/json','asaas-access-token':secret},
  });
  assert.equal(await receiveAsaasWebhook(req,null,{db,account,secret,provider:api,send:(_res,status)=>status}),200);
  assert.equal(state(db),'delinquent');

  remote.set(second.id,{...second,...confirmed});
  await trackPaymentLookups(db,account,api).payment(second.id);
  assert.equal(state(db),'active');
  remote.set(second.id,second);
  await refreshFinanceReceipts(db,account,'sandbox',api);
  assert.equal(state(db),'delinquent');

  remote.set(second.id,{...second,...confirmed});
  await refreshFinanceReceipts(db,account,'sandbox',api);
  assert.equal(state(db),'active');
  changeCustomerSituation(db,new URLSearchParams({customer:'client',situation:'cancelled',date:today(),reason:'Contrato encerrado'}),1);
  await refreshFinanceReceipts(db,account,'sandbox',api);
  assert.equal(state(db),'cancelled');
  db.close();
});


test('situação financeira do Asaas independe do acesso e do status operacional',()=>{
  const db=fixture();
  const financial=db.prepare('SELECT situation FROM customer_asaas_situations WHERE customer_id=? AND financial_account_id=?');
  db.exec("UPDATE customer_products SET status='suspended'; UPDATE customer_sources SET billing_status='delinquent'");
  assert.equal(state(db),'suspended');
  assert.equal(financial.get('client',account).situation,'active');
  assert.equal(financial.get('client','sandbox:other'),undefined);
  const dueDate=db.prepare("SELECT date('now','-3 hours','-20 days') AS due").get().due;
  const payment={id:'pay_test',customer:'cus_test',billingType:'BOLETO',status:'OVERDUE',value:80,dueDate};
  const id=storePayment(db,account,payment,'client');
  db.prepare("INSERT INTO receivables VALUES ('r','client','product',NULL,'monthly',?,?,8000)").run(period,dueDate);
  db.prepare("INSERT INTO payment_items VALUES (?,'client','r',NULL)").run(id);
  assert.equal(financial.get('client',account).situation,'delinquent');
  storePayment(db,account,{...payment,status:'CONFIRMED',paymentDate:today()},'client');
  assert.equal(financial.get('client',account).situation,'active');
  assert.equal(state(db),'suspended');
  db.close();
});


test('ajuste financeiro é auditado, pode ser revertido e não herda a situação operacional',()=>{
  const db=fixture();
  const read=db.prepare('SELECT * FROM customer_financial_situations WHERE customer_id=? AND financial_account_id=?');
  const change=(situation,details={})=>changeCustomerFinancialSituation(db,account,
    new URLSearchParams({customer:'client',situation,...details}),1);
  changeCustomerSituation(db,new URLSearchParams({customer:'client',situation:'suspended'}),1);
  assert.equal(read.get('client',account).situation,'active');
  assert.equal(matchesCustomerFilter({financial_situation:'active',situation:'suspended'},'suspensos'),false);
  change('suspended');
  assert.equal(read.get('client',account).situation,'suspended');
  assert.equal(read.get('client','sandbox:other'),undefined);
  assert.throws(()=>change('cancelled',{date:today()}),/motivo/);
  change('cancelled',{date:today(),reason:'Encerramento confirmado'});
  assert.equal(read.get('client',account).cancellation_reason,'Encerramento confirmado');
  change('auto');
  const resumed=read.get('client',account);
  assert.equal(resumed.situation,'active');
  assert.equal(resumed.selection,'auto');
  assert.equal(resumed.cancellation_reason,null);
  assert.equal(state(db),'suspended');
  assert.equal(db.prepare('SELECT count(*) AS total FROM customer_financial_situation_changes WHERE changed_by=1').get().total,3);
  db.close();
});
