import { randomUUID } from 'node:crypto';
import { closingPlan, individualClosingSignature, issueClosingItem } from './closing.mjs';
import { timestamp, transaction } from './portfolio.mjs';

export const closingInterval = 5000;
const leaseDuration = 90000;
const maxRateRetries = 3;

export function queueClosingBatch(db,{period,account,signature,receivableId,prepareReceivable,userId,provider,onQueued,now=timestamp()}) {
  if (!provider) throw new Error('A conta de emissão ainda não está configurada.');
  const individual = receivableId!==undefined || Boolean(prepareReceivable);
  if (individual && !prepareReceivable && (!receivableId || !signature?.startsWith('individual:'))) {
    throw new Error('Selecione uma cobrança na simulação.');
  }
  return transaction(db,()=>{
    const active = db.prepare(`
      SELECT q.*,b.user_id FROM closing_batch_queue q JOIN issued_batches b ON b.id=q.batch_id
      WHERE q.financial_account_id=? AND q.completed_at IS NULL
    `).get(account);
    if (active) {
      if (active.user_id===userId && active.plan_signature===signature && active.billing_period===period &&
        (!individual || db.prepare('SELECT 1 FROM closing_batch_items WHERE batch_id=? AND receivable_id=?').get(active.batch_id,receivableId))) return active.batch_id;
      throw new Error('Já existe um lote desta conta em andamento.');
    }
    if (prepareReceivable) receivableId = prepareReceivable();
    const plan = closingPlan(db,period,account);
    const rows = individual ? plan.ready.filter(row=>row.id===receivableId) : plan.ready;
    const expected = individual && rows.length ? individualClosingSignature(period,account,rows[0]) : plan.signature;
    if (prepareReceivable && !rows.length) {
      const reason = plan.items.find(row=>row.id===receivableId)?.reason;
      throw new Error(reason || 'A cobrança precisa de revisão antes de emitir.');
    }
    if (!rows.length || (!prepareReceivable && signature!==expected)) throw new Error(individual
      ? 'A cobrança mudou ou já foi processada. Simule o fechamento novamente.'
      : 'A lista de emissão mudou. Simule o fechamento novamente.');
    const id = randomUUID();
    const cooldown = db.prepare('SELECT max(next_at) AS until_at FROM closing_batch_queue WHERE financial_account_id=?').get(account)?.until_at;
    db.prepare('INSERT INTO issued_batches (id,user_id,submitted_at,planned) VALUES (?,?,?,?)').run(id,userId,now,rows.length);
    db.prepare(`
      INSERT INTO closing_batch_queue (batch_id,financial_account_id,billing_period,plan_signature,next_at) VALUES (?,?,?,?,?)
    `).run(id,account,period,expected,Math.max(now,cooldown ?? 0));
    const insert = db.prepare(`
      INSERT INTO closing_batch_items (batch_id,position,receivable_id,payer_id,amount_cents,due_date) VALUES (?,?,?,?,?,?)
    `);
    rows.forEach((row,index)=>insert.run(id,index+1,row.id,row.payer_id,row.amount_cents,row.due_date));
    onQueued?.(id);
    return id;
  });
}

function claim(db,account,now) {
  return transaction(db,()=>{
    const batch = db.prepare(`
      SELECT q.*,b.user_id FROM closing_batch_queue q JOIN issued_batches b ON b.id=q.batch_id
      WHERE q.financial_account_id=? AND q.completed_at IS NULL AND q.next_at<=?
        AND (q.lease_until IS NULL OR q.lease_until<=?)
    `).get(account,now,now);
    if (!batch) return null;
    const row = db.prepare(`
      SELECT i.*, r.id, r.customer_id, r.customer_product_id, r.type_code, cp.product_id, p.name AS product_name, ct.name AS type_name,
        EXISTS (SELECT 1 FROM activation_start_jobs a WHERE a.batch_id=i.batch_id) AS automatic_start
      FROM closing_batch_items i JOIN receivables r ON r.id=i.receivable_id JOIN customer_products cp ON cp.id=r.customer_product_id
      JOIN products p ON p.id=cp.product_id JOIN charge_types ct ON ct.code=r.type_code
      WHERE i.batch_id=? AND i.result IS NULL ORDER BY i.position LIMIT 1
    `).get(batch.batch_id);
    if (!row) return null;
    const token = randomUUID();
    db.prepare('UPDATE closing_batch_queue SET lease_token=?,lease_until=? WHERE batch_id=?')
      .run(token,now+leaseDuration,batch.batch_id);
    return {batch,row,token};
  });
}

const resultUpdates = {
  issued:'UPDATE issued_batches SET issued=issued+1 WHERE id=?',
  review:'UPDATE issued_batches SET review=review+1 WHERE id=?',
  rejected:'UPDATE issued_batches SET rejected=rejected+1 WHERE id=?',
};

export async function runNextClosingItem(db,{account,provider,clock=timestamp}) {
  if (!provider) return false;
  const job = claim(db,account,clock());
  if (!job) return false;
  const {batch,row,token} = job;
  const id = batch.batch_id;
  const holdStatement = db.prepare('UPDATE closing_batch_queue SET lease_until=? WHERE batch_id=? AND lease_token=?');
  const hold = ()=>Boolean(holdStatement.run(clock()+leaseDuration,id,token).changes);
  const heartbeat = setInterval(()=>{
    try { hold(); }
    catch (error) { console.error('Falha no bloqueio do lote:',error.code ?? error.name); }
  },leaseDuration/3);
  heartbeat.unref();

  try {
    const outcome = await issueClosingItem(db,{row,period:batch.billing_period,account,userId:batch.user_id,
      provider,hold,recovering:Boolean(batch.lease_token)});
    transaction(db,()=>{
      if (!hold()) return;
      const now = clock();
      const next = now+(outcome.delay ?? closingInterval);
      let completed = null;
      if (outcome.limited && row.rate_retries<maxRateRetries) {
        db.prepare('UPDATE closing_batch_items SET rate_retries=rate_retries+1 WHERE batch_id=? AND position=?').run(id,row.position);
        // A recovered request that might have reached Asaas must remain a reconciliation on retry.
        if (outcome.result==='review') {
          db.prepare('UPDATE closing_batch_queue SET next_at=?,lease_until=? WHERE batch_id=? AND lease_token=?').run(next,next,id,token);
          return;
        }
      } else {
        db.prepare('UPDATE closing_batch_items SET result=? WHERE batch_id=? AND position=?').run(outcome.result,id,row.position);
        db.prepare(resultUpdates[outcome.result]).run(id);
        if (!db.prepare('SELECT 1 FROM closing_batch_items WHERE batch_id=? AND result IS NULL LIMIT 1').get(id)) completed = now;
      }
      db.prepare(`
        UPDATE closing_batch_queue SET next_at=?,lease_token=NULL,lease_until=NULL,completed_at=?
        WHERE batch_id=? AND lease_token=?
      `).run(next,completed,id,token);
    });
    return true;
  } finally {
    clearInterval(heartbeat);
  }
}

export function startClosingWorker(db,account,provider) {
  if (!provider) return;
  let working = false;
  async function tick() {
    if (working) return;
    working = true;
    try { await runNextClosingItem(db,{account,provider}); }
    catch (error) { console.error('Falha na fila de fechamento:',error.code ?? error.name); }
    finally { working = false; }
  }
  setInterval(tick,1000).unref();
  void tick();
}

export function closingBatchFor(db,{account,userId,id,period}) {
  const select = `
    SELECT b.*,q.completed_at,q.next_at,q.lease_token,q.lease_until,q.billing_period,q.plan_signature
    FROM issued_batches b LEFT JOIN closing_batch_queue q ON q.batch_id=b.id
    WHERE b.user_id=?
  `;
  const batch = id
    ? db.prepare(select+' AND b.id=? AND (q.financial_account_id IS NULL OR q.financial_account_id=?)').get(userId,id,account)
    : db.prepare(select+` AND q.financial_account_id=? AND (q.billing_period=? OR q.completed_at IS NULL)
      ORDER BY CASE WHEN q.completed_at IS NULL THEN 0 ELSE 1 END,b.submitted_at DESC,b.id LIMIT 1`).get(userId,account,period);
  if (!batch) return null;
  const rows = db.prepare(`
    SELECT i.*,c.name AS customer_name,c.id AS customer_id,p.name AS product_name,ct.name AS type_name,
      (SELECT b.bank_slip_url FROM payment_items pi JOIN payments b ON b.id=pi.payment_id
       JOIN issue_attempts a ON a.receivable_id=pi.receivable_id AND a.reference=b.external_reference
       WHERE i.result='issued' AND pi.receivable_id=i.receivable_id AND pi.released_at IS NULL AND b.financial_account_id=?
         AND b.amount_cents=i.amount_cents AND b.due_date=i.due_date
         AND b.status NOT IN ('DELETED','CANCELLED','REFUNDED') AND b.bank_slip_url IS NOT NULL
       ORDER BY b.id LIMIT 1) AS bank_slip_url
    FROM closing_batch_items i JOIN receivables r ON r.id=i.receivable_id JOIN customers c ON c.id=r.customer_id
    JOIN customer_products cp ON cp.id=r.customer_product_id JOIN products p ON p.id=cp.product_id
    JOIN charge_types ct ON ct.code=r.type_code WHERE i.batch_id=? ORDER BY i.position
  `).all(account,batch.id);
  const {lease_token,lease_until,plan_signature,...safe} = batch;
  return {...safe,rows,individual:plan_signature?.startsWith('individual:'),active:Boolean(batch.billing_period && batch.completed_at===null),
    running:Boolean(lease_token && lease_until>timestamp() && batch.next_at<=timestamp())};
}
