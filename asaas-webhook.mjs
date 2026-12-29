import { timingSafeEqual } from 'node:crypto';
import { storePayment,timestamp,transaction } from './portfolio.mjs';

import { observeAsaasPayment } from './payment-observations.mjs';
import { queueFiscalPayment } from './fiscal.mjs';
import { mirrorAsaasPayer } from './customer-profile.mjs';

export const asaasWebhookPath = '/webhooks/asaas';
const invoiceEvents = new Set(['INVOICE_AUTHORIZED','INVOICE_ERROR']);
const paymentEvent = /^PAYMENT_[A-Z_]{1,70}$/;
const reference = /^[a-z\d_&.-]{1,180}$/i;

export function mirrorAsaasPayment(db,account,payment) {
  const payer=db.prepare("SELECT customer_id FROM customer_sources WHERE source='asaas' AND source_account=? AND external_id=?")
    .get(account,payment.customer);
  return storePayment(db,account,payment,payer?.customer_id);
}

function validToken(header,secret) {
  if (typeof header!=='string' || typeof secret!=='string' || secret.length<32) return false;
  const supplied = Buffer.from(header);
  const expected = Buffer.from(secret);
  return supplied.length===expected.length && timingSafeEqual(supplied,expected);
}

export async function receiveAsaasWebhook(req,res,{db,account,secret,provider,send}) {
  const reply = (code,body='') => send(res,code,body,'text/plain; charset=utf-8');
  if (req.method!=='POST') return reply(405);
  if (!validToken(req.headers['asaas-access-token'],secret)) return reply(401);
  if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase()!=='application/json') return reply(415);

  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 256*1024) return reply(413);
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks)); }
  catch { return reply(400,'JSON inválido.'); }
  if (typeof body?.event!=='string') return reply(400,'Evento inválido.');
  const isPayment = paymentEvent.test(body.event);
  if (!isPayment && !invoiceEvents.has(body.event)) return reply(200);
  const resource = isPayment ? body.payment : body.invoice;
  const payment = isPayment ? resource?.id : resource?.payment;
  const isReference = value => typeof value==='string' && reference.test(value);
  if (!isReference(body.id) || !isReference(resource?.id) || (payment != null && !isReference(payment))) {
    return reply(400,'Identificador inválido.');
  }
  const status = typeof resource.status==='string' && /^[A-Z_]{1,48}$/.test(resource.status) ? resource.status : null;
  const createdAt = typeof body.dateCreated==='string' && /^\d{4}-\d{2}-\d{2}[T ][\d:.+Z-]{8,28}$/.test(body.dateCreated)
    ? body.dateCreated : null;
  const alreadyReceived=db.prepare('SELECT 1 FROM asaas_webhook_events WHERE financial_account_id=? AND external_event_id=?');
  if (alreadyReceived.get(account,body.id)) return reply(200);
  const observedAt=timestamp();
  let latest,payer;
  if (provider && isPayment) {
    try {
      latest=await provider.payment(payment);
      if (latest.id!==payment) return reply(503);
    } catch (error) {
      if (error.status!==404 || body.event!=='PAYMENT_DELETED') return reply(503);
      latest={...resource,deleted:true};
    }
    const known=db.prepare("SELECT 1 FROM customer_sources WHERE source='asaas' AND source_account=? AND external_id=?");
    if (latest.customer && !known.get(account,latest.customer) && provider.customer && !latest.deleted) {
      try {
        payer=await provider.customer(latest.customer);
        if (payer.id!==latest.customer) return reply(503);
      } catch {
        return reply(503);
      }
    }
  }
  const receivedAt=timestamp();
  transaction(db,()=>{
    const inserted=db.prepare(`
    INSERT INTO asaas_webhook_events
      (financial_account_id,external_event_id,event_type,payment_external_id,invoice_external_id,resource_status,source_created_at,received_at)
    VALUES (?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING
  `).run(account,body.id,body.event,payment ?? null,isPayment ? null : resource.id,status,createdAt,receivedAt);
    if (!inserted.changes) return;
    if (payer) mirrorAsaasPayer(db,account,payer);
    if (latest) observeAsaasPayment(db,account,latest,observedAt);
    if (body.event==='PAYMENT_RECEIVED' && ['RECEIVED','RECEIVED_IN_CASH'].includes(latest?.status ?? status) && !latest?.deleted) {
      queueFiscalPayment(db,account,payment,receivedAt);
    }
  });
  return reply(200);
}
