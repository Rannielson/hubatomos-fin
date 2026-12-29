import { storePayment,timestamp,transaction } from './portfolio.mjs';

export function recordPaymentObservation(db,account,id,observedAt) {
  return db.prepare(`
    INSERT INTO payment_provider_observations VALUES (?,?,?)
    ON CONFLICT(financial_account_id,external_payment_id) DO UPDATE SET observed_at=excluded.observed_at
    WHERE payment_provider_observations.observed_at<=excluded.observed_at
  `).run(account,id,observedAt).changes>0;
}

export function observeAsaasPayment(db,account,payment,observedAt) {
  if (!recordPaymentObservation(db,account,payment.id,observedAt)) return true;
  const owner=db.prepare("SELECT customer_id FROM customer_sources WHERE source='asaas' AND source_account=? AND external_id=?")
    .get(account,payment.customer);
  if (!storePayment(db,account,payment,owner?.customer_id)) throw new Error('Cobrança do Asaas incompleta.');
  return true;
}

export function trackPaymentLookups(db,account,provider) {
  if (!provider) return provider;
  return {...provider,payment:async id=>{
    const observedAt=timestamp();
    const payment=await provider.payment(id);
    if (payment?.id===id && db.prepare('SELECT 1 FROM payments WHERE financial_account_id=? AND external_id=?').get(account,id)) {
      transaction(db,()=>observeAsaasPayment(db,account,payment,observedAt));
    }
    return payment;
  }};
}
