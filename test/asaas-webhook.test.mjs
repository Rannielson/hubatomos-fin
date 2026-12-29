import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { receiveAsaasWebhook } from '../asaas-webhook.mjs';

test('webhook do Asaas autentica e registra cada evento uma única vez', async () => {
  const db = new DatabaseSync(':memory:');
  const account = 'sandbox:teste';
  for (const migration of ['002_carteira.sql','003_operacao.sql','007_eventos_asaas.sql','012_financeiro.sql','014_nfse.sql','024_payment_reconciliation.sql']) {
    db.exec(readFileSync(new URL('../db/'+migration,import.meta.url),'utf8'));
  }
  db.exec("INSERT INTO financial_accounts VALUES ('sandbox:teste','sandbox','teste');");
  const secret = 'tok_test_'+'a'.repeat(32);
  const send = (_res,code) => code;
  let unavailable=true, currentStatus='CONFIRMED', queries=0;
  const provider={payment:async id=>{
    queries++;
    if (unavailable) throw new Error('intermitente');
    return {id,status:currentStatus,customer:'cus_teste',value:80,billingType:'BOLETO',
      dueDate:'2026-12-20',paymentDate:'2026-12-10'};
  }};
  const call = (body,token=secret) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{
      method:'POST',headers:{'content-type':'application/json','asaas-access-token':token},
    });
    return receiveAsaasWebhook(req,null,{db,account,secret,provider,send});
  };
  const payment = {id:'evt_pagamento&01',event:'PAYMENT_RECEIVED',dateCreated:'2026-12-02 16:43:02',
    payment:{id:'pay_teste',status:'RECEIVED'}};
  assert.equal(await call(payment,'incorreto'),401);
  assert.equal(await call({...payment,payment:null}),400);
  const confirmed={...payment,id:'evt_confirmado',event:'PAYMENT_CONFIRMED',payment:{...payment.payment,status:'CONFIRMED'}};
  assert.equal(await call(confirmed),503);
  assert.equal(db.prepare('SELECT count(*) AS count FROM asaas_webhook_events').get().count,0);
  unavailable=false;
  assert.equal(await call(confirmed),200);
  assert.equal(db.prepare('SELECT status FROM payments').get().status,'CONFIRMED');
  currentStatus='RECEIVED';
  assert.equal(await call(payment),200);
  assert.equal(await call(payment),200);
  assert.equal(await call({...confirmed,id:'evt_confirmado_atrasado'}),200);
  assert.equal(queries,4);
  assert.deepEqual({...db.prepare('SELECT status,paid_date,amount_cents FROM payments').get()},
    {status:'RECEIVED',paid_date:'2026-12-10',amount_cents:8000});
  assert.equal(await call({id:'evt_autorizada',event:'INVOICE_AUTHORIZED',
    invoice:{id:'inv_teste',payment:'pay_teste',status:'AUTHORIZED'}}),200);
  const rows = db.prepare('SELECT * FROM asaas_webhook_events ORDER BY event_type DESC').all();
  assert.equal(rows.length,4);
  assert.equal(rows[0].payment_external_id,'pay_teste');
  assert.equal(rows[0].source_created_at,payment.dateCreated);
  const invoice=rows.find(row=>row.invoice_external_id);
  assert.equal(invoice.invoice_external_id,'inv_teste');
  assert.equal(invoice.resource_status,'AUTHORIZED');
});
