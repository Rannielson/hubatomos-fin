import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {closingPlan,issueConfiguration,prepareMonthly,reviewTermsList} from '../closing.mjs';
import {runNextClosingItem} from '../closing-queue.mjs';
import {recordActivation} from '../activation-webhook.mjs';
import {runNextActivationStart,startDueDate} from '../activation-start.mjs';
import {customerProfile} from '../customer-profile.mjs';
import {reconcileMonthly} from '../reconcile-monthly.mjs';
import {billingDueDate,currentPeriod,today} from '../portfolio.mjs';

const account = 'sandbox:teste';
const period = currentPeriod();
const tenant = 'a0ec0f85-d633-4632-af86-e3ee03ca49cd';
function fixture () {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const file of ['001_auth.sql','002_carteira.sql','003_operacao.sql','008_pagador_por_produto.sql','009_boletos_manuais.sql','005_fila_fechamento.sql', '006_cadastro_pagador.sql', '010_perfis_clientes.sql', '011_start_automatico.sql', '012_financeiro.sql', '016_emails_cobranca.sql']) {
    db.exec(readFileSync(new URL('../db/'+file,import.meta.url),'utf8'));
  }
  db.exec(`
    INSERT INTO users VALUES (1,'Teste','teste@example.com','teste',1,1);
    INSERT INTO customers VALUES ('c','Empresa teste','12345678901');
    INSERT INTO financial_accounts VALUES ('sandbox:teste','sandbox','teste');
    INSERT INTO customer_sources VALUES ('asaas','sandbox:teste','cus_teste','c','Empresa','active',NULL,1);
    INSERT INTO customer_products VALUES ('p','c','chat','active');
    INSERT INTO source_products VALUES ('atomos_chat','${tenant}','p');
    INSERT INTO product_terms VALUES ('p','Plano',7000,15000,31,NULL,0);
    INSERT INTO contracts VALUES ('ct','p',NULL,'Plano','${today()}',NULL,7000,15000,31,NULL);
  `);
  return db;
}

test('fila de revisão e contador de fechamento usam o mesmo critério',()=>{
  const db=fixture();
  assert.equal(reviewTermsList(db).length,1);
  assert.equal(closingPlan(db,period,account).missingTerms,1);
  db.exec("UPDATE product_terms SET approved=1 WHERE customer_product_id='p'");
  assert.equal(reviewTermsList(db).length,0);
  assert.equal(closingPlan(db,period,account).missingTerms,0);
});

test('primeira conexão emite Start com D+5 do recebimento uma única vez',async()=>{
  const db=fixture();
  const received = Date.now();
  const event={id:'event-first',empresa_id:tenant,nome_empresa:'Empresa teste',ocorrido_em:'2022-01-01T00:00:00Z'};
  db.exec("UPDATE product_terms SET approved=1 WHERE customer_product_id='p'");
  recordActivation(db,event,account,received);
  recordActivation(db,{...event,id:'event-duplicate'},account,received);
  recordActivation(db,event,account,received);
  prepareMonthly(db,period);
  assert.equal(db.prepare('SELECT count(*) AS n FROM activation_events').get().n,1);
  assert.match(closingPlan(db,period,account).items.find(row=>row.type_code==='monthly').reason,/Start/);
  const provider = issueConfiguration(true,'sandbox');
  await runNextActivationStart(db,{account,provider,loadCompany:()=>assert.fail('Cadastro já completo')});
  await runNextClosingItem(db,{account,provider});
  const result = db.prepare("SELECT result,due_date,amount_cents FROM closing_batch_items").get();
  assert.deepEqual({...result},{result:'issued',due_date:startDueDate(received),amount_cents:15000});
  assert.equal(startDueDate(Date.parse('2026-01-29T01:00:00Z')),'2026-02-02');
  assert.equal(await runNextActivationStart(db,{account,provider}),false);
  assert.deepEqual(closingPlan(db,period,account).ready.map(row=>row.type_code),['monthly']);
});

test('primeira conexão cadastra empresa e pagador completos antes de emitir',async()=>{
  const db=fixture();
  const id='tenant-new';
  const event={id:'event-new',empresa_id:id,nome_empresa:'Empresa nova',ocorrido_em:new Date().toISOString()};
  const raw={id,name:event.nome_empresa,legal_name:'Empresa Nova Ltda.',document:'62548499000123',status:'active',
    address:{street:'Rua de Teste',number:'359',complement:'Sala 3',neighborhood:'Centro',city:'Recife',state:'PE',cep:'50030000'},
    contact:{name:'Pessoa de Teste',email:'contato@example.com',phone:'+55 81 90000-0000'},
    financial:{billing_email:'financeiro@example.com',setup_price:730,monthly_price:690,due_day:10}};
  let created = 0;
  const provider = {...issueConfiguration(true,'sandbox'),createCustomer:async body=>{
    created++;
    assert.equal(body.email,'financeiro@example.com');
    assert.equal(body.mobilePhone,'81900000000');
    assert.equal(body.addressNumber,'359');
    assert.equal(body.postalCode,'50030000');
    assert.equal(body.province,'Centro');
    return {...body,id:'cus_novo'};
  }};
  recordActivation(db,event,account);
  await runNextActivationStart(db,{account,provider,loadCompany: async tenantId=>{
    assert.equal(tenantId,id);
    return raw;
  }});
  await runNextClosingItem(db,{account,provider});
  const customer = db.prepare('SELECT * FROM customers WHERE document=?').get(raw.document);
  assert.equal(created,1);
  assert.equal(customer.name,raw.legal_name);
  const profile = customerProfile(db,customer,account);
  assert.equal(profile.address.city,'Recife');
  assert.equal(profile.email,'contato@example.com');
  assert.equal(profile.billingEmail,'financeiro@example.com');
  db.prepare('INSERT INTO customer_billing_emails VALUES (?,?,?)').run(account,customer.id,'conciliado@example.com');
  const reconciled=customerProfile(db,customer,account);
  assert.equal(reconciled.email,'contato@example.com');
  assert.equal(reconciled.billingEmail,'conciliado@example.com');
  assert.equal(customerProfile(db,customer,'sandbox:outro').billingEmail,'financeiro@example.com');
  assert.equal(db.prepare('SELECT result,amount_cents FROM closing_batch_items').get().amount_cents,73000);
  assert.equal(db.prepare('SELECT result FROM closing_batch_items').get().result,'issued');
});

test('Start já existente no Asaas em outro mês impede emissão automática',async()=>{
  const db=fixture();
  db.exec("UPDATE product_terms SET approved=1 WHERE customer_product_id='p'");
  recordActivation(db,{id:'event-remote',empresa_id:tenant,nome_empresa:'Empresa teste',ocorrido_em:new Date().toISOString()},account);
  const provider={
    payments:async({customer})=>[{id:'pay_prior',customer,status:'RECEIVED',billingType:'BOLETO',value:150,
      description:'ÁtomosChat · Start',dueDate:'2024-01-20'}],
    create:()=>assert.fail('O Asaas já tem Start'),
  };
  await runNextActivationStart(db,{account,provider});
  await runNextClosingItem(db,{account,provider});
  assert.equal(db.prepare('SELECT result FROM closing_batch_items').get().result,'review');
});

test('conciliação de mensalidade exige par único e não religa cobranças',()=>{
  const db=fixture();
  const due=billingDueDate(period,31);
  const payment=db.prepare(`
    INSERT INTO payments (id,financial_account_id,customer_id,external_payer_id,external_id,payment_method,status,amount_cents,due_date)
    VALUES (?,'sandbox:teste','c','cus_teste',?,'BOLETO','PENDING',7000,?)
  `);
  payment.run('b','pay_1',due);
  payment.run('b2','pay_2',due);
  assert.equal(reconcileMonthly(db,period,account,true).filter(row=>row.product).length,0);
  db.exec("UPDATE payments SET status='DELETED' WHERE id='b2'");
  assert.equal(reconcileMonthly(db,period,account,true).filter(row=>row.product).length,1);
  assert.equal(reconcileMonthly(db,period,account,true).filter(row=>row.product).length,0);
  assert.equal(db.prepare('SELECT type_code FROM receivables').get().type_code,'monthly');
});
