import { pathToFileURL } from 'node:url';
import { openDatabase } from './auth.mjs';
import { linkPayment } from './customer-ops.mjs';
import { asaas } from './providers.mjs';
import { billingDueDate,currentPeriod,financialId,storePayment,transaction } from './portfolio.mjs';

function assess(db,period,account) {
  const payments = db.prepare(`
    SELECT b.*,c.name AS customer_name,pr.payment_id AS excluded,pm.description,
      (SELECT count(*) FROM payment_items i WHERE i.payment_id=b.id AND i.released_at IS NULL) AS linked
    FROM payments b LEFT JOIN customers c ON c.id=b.customer_id LEFT JOIN payment_reviews pr ON pr.payment_id=b.id
    LEFT JOIN payment_metadata pm ON pm.payment_id=b.id
    WHERE b.financial_account_id=? AND b.due_date BETWEEN ? AND ? AND b.payment_method='BOLETO'
      AND b.status IN ('PENDING','OVERDUE','RECEIVED','CONFIRMED','RECEIVED_IN_CASH')
    ORDER BY b.due_date,b.external_id
  `).all(account,period+'-01',billingDueDate(period,31));
  const products = db.prepare(`
    SELECT cp.*,pr.name,pt.monthly_cents,pt.due_day FROM customer_products cp
    JOIN products pr ON pr.id=cp.product_id JOIN product_terms pt ON pt.customer_product_id=cp.id
    WHERE cp.status='active' AND pt.monthly_cents>0 AND pt.due_day IS NOT NULL
  `).all();
  const key = (customer,cents,date) => JSON.stringify([customer,cents,date]);
  const counts = new Map();
  for (const row of payments.filter(row=>!row.excluded)) {
    const group = key(row.customer_id,row.amount_cents,row.due_date);
    counts.set(group,(counts.get(group) ?? 0)+1);
  }
  const groups = new Map();
  for (const product of products) {
    const group = key(product.customer_id,product.monthly_cents,billingDueDate(period,product.due_day));
    if (!groups.has(group)) groups.set(group,[]);
    groups.get(group).push(product);
  }
  const existing = db.prepare(`
    SELECT r.*, (SELECT count(*) FROM payment_items i WHERE i.receivable_id=r.id AND i.released_at IS NULL) AS linked,
      a.state AS attempt
    FROM receivables r LEFT JOIN issue_attempts a ON a.receivable_id=r.id
    WHERE r.customer_product_id=? AND r.billing_period=? AND r.type_code='monthly'
  `);
  return payments.map(payment=>{
    if (payment.linked || payment.excluded) return {payment,reason:payment.linked?'já vinculado':'fora da carteira'};
    if (!payment.customer_id) return {payment,reason:'sem cliente vinculado'};
    if (payment.external_reference?.startsWith('carteira:')) return {payment,reason:'emissão pendente de conciliação'};
    const group = key(payment.customer_id,payment.amount_cents,payment.due_date);
    if (counts.get(group)>1) return {payment,reason:'boletos com cliente, valor e vencimento iguais'};
    const candidates = groups.get(group) ?? [];
    if (candidates.length!==1) return {payment,reason:candidates.length?'mais de um produto compatível':'sem produto com valor e vencimento iguais'};
    const product = candidates[0];
    const description = (payment.description ?? '').normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase();
    const mentionsChat = /plataforma de atendimento|omnichannel|atomoschat|whatsapp/.test(description);
    const mentionsGestao = /gestao financeira|plataforma financ|sistema financeir|atomosgestao/.test(description);
    if (/rastreamento|consultoria|implantacao|\b(start|setup)\b/.test(description)
      || (product.product_id==='chat' && mentionsGestao) || (product.product_id==='gestao' && mentionsChat)) {
      return {payment,reason:'descrição indica outro serviço ou cobrança combinada'};
    }
    const expected = existing.get(product.id,period);
    if (expected && (expected.linked || ['sending','unknown','done'].includes(expected.attempt)
      || expected.amount_cents!==payment.amount_cents || expected.due_date!==payment.due_date)) {
      return {payment,reason:'competência já vinculada ou em revisão'};
    }
    return {payment,product,reason:'correspondência única'};
  });
}

export function reconcileMonthly(db,period,account,apply=false) {
  const run = () => {
    const results = assess(db,period,account);
    if (apply) for (const {payment,product} of results) {
      if (product) linkPayment(db,payment,product,'monthly',period);
    }
    return results;
  };
  return apply ? transaction(db,run) : run();
}

async function refresh(db,api,period,account) {
  const rows = await api.payments({billingType:'BOLETO','dueDate[ge]':period+'-01','dueDate[le]':billingDueDate(period,31)});
  return transaction(db,()=>{
    const payer = db.prepare("SELECT customer_id FROM customer_sources WHERE source='asaas' AND source_account=? AND external_id=? AND source_status='active'");
    const update = db.prepare('SELECT external_id FROM payments WHERE financial_account_id=? AND payment_method=\'BOLETO\' AND due_date BETWEEN ? AND ?');
    const reported = new Set(rows.map(row=>row.id));
    // Do not apply from a partial or stale snapshot when an existing charge has disappeared from the live list.
    const missing = update.all(account,period+'-01',billingDueDate(period,31)).filter(row=>!reported.has(row.external_id));
    for (const row of rows) storePayment(db,account,row,payer.get(account,row.customer)?.customer_id);
    return missing.length;
  });
}

async function main() {
  const db = openDatabase();
  const period = currentPeriod();
  const environment = process.env.ASAAS_ENVIRONMENT || 'production';
  const account = financialId(environment);
  const apply = process.argv.includes('--apply');
  if (process.argv.includes('--refresh')) {
    const missing = await refresh(db,asaas(process.env.ASAAS_READ_TOKEN,environment),period,account);
    if (missing) throw new Error(missing+' cobranças da carteira não estão na listagem atual do Asaas. Revise a sincronização antes de executar o lote.');
  }
  const rows = reconcileMonthly(db,period,account,apply);
  const totals = rows.reduce((acc,row)=>({...acc,[row.reason]:(acc[row.reason] ?? 0)+1}),{});
  console.log(JSON.stringify({period,applied:apply,totals,
    matched:rows.filter(row=>row.product).map(row=>[row.payment.customer_name,row.product.name,row.payment.amount_cents,row.payment.due_date]),
    pending:rows.filter(row=>!row.payment.linked && !row.payment.excluded && !row.product).map(row=>[row.payment.customer_name,row.payment.amount_cents,row.payment.due_date,row.reason])},null,2));
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) main().catch(error=>{
  console.error(error.message);
  process.exitCode=1;
});
