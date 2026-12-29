import { randomUUID } from 'node:crypto';
import { BankSlipPdfError,boletoTone,chargeEmail,charges,editableCharge,readChargeBoleto,sendChargeEmail } from './charges.mjs';
import { FinanceInputError } from './finance.mjs';
import { amountCents,timestamp,transaction } from './portfolio.mjs';

export function prepareBoletoBatch(db,{account,userId,rows,listUrl,demo=false}) {
  if (!rows.length) throw new FinanceInputError('Selecione pelo menos um boleto.');
  const id=randomUUID();
  return transaction(db,()=>{
    db.prepare('INSERT INTO boleto_mail_batches (id,financial_account_id,user_id,list_url,created_at) VALUES (?,?,?,?,?)')
      .run(id,account,userId,listUrl,timestamp());
    const insert=db.prepare(`
      INSERT INTO boleto_mail_items (batch_id,external_payment_id,payer_id,customer_name,recipient,amount_cents,due_date,tone,state,note)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `);
    for (const row of rows) {
      const recipient=demo?'financeiro@example.test':chargeEmail(db,account,row);
      insert.run(id,row.external_id,row.external_payer_id,row.customer_name,recipient,row.amount_cents,row.due_date,
        boletoTone(row.status,row.due_date),recipient?'ready':'blocked',recipient?null:'Sem e-mail financeiro cadastrado.');
    }
    return id;
  });
}

export function boletoBatch(db,account,userId,id) {
  const batch=db.prepare('SELECT * FROM boleto_mail_batches WHERE id=? AND financial_account_id=? AND user_id=?')
    .get(id,account,userId);
  return batch && {...batch,items:db.prepare('SELECT * FROM boleto_mail_items WHERE batch_id=? ORDER BY due_date,customer_name,external_payment_id').all(id)};
}

export function latestBoletoBatch(db,account,userId) {
  return db.prepare('SELECT id FROM boleto_mail_batches WHERE financial_account_id=? AND user_id=? AND confirmed_at IS NOT NULL ORDER BY confirmed_at DESC LIMIT 1')
    .get(account,userId)?.id;
}

export function confirmBoletoBatch(db,{account,userId,id,demo=false}) {
  return transaction(db,()=>{
    const batch=boletoBatch(db,account,userId,id);
    if (!batch) throw new FinanceInputError('Lote indisponível.');
    if (batch.confirmed_at) return;
    if (!batch.items.some(item=>item.state==='ready')) throw new FinanceInputError('Nenhum boleto deste lote pode ser enviado.');
    if (db.prepare(`
      SELECT 1 FROM boleto_mail_items i JOIN boleto_mail_batches b ON b.id=i.batch_id
      WHERE b.financial_account_id=? AND i.state IN ('pending','sending') LIMIT 1
    `).get(account)) throw new FinanceInputError('Já existe um lote em andamento. Aguarde a conclusão para enviar outro.');
    const claimed=db.prepare('UPDATE boleto_mail_batches SET confirmed_at=? WHERE id=? AND confirmed_at IS NULL').run(timestamp(),id);
    if (!claimed.changes) return;
    db.prepare(`UPDATE boleto_mail_items SET state=? WHERE batch_id=? AND state='ready'`).run(demo?'sent':'pending',id);
  });
}

export async function runBoletoBatchItem(db,account,provider,mail) {
  const item=transaction(db,()=>{
    db.prepare(`
      UPDATE boleto_mail_items SET state='review',note='Envio interrompido. Confira a entrega antes de reenviar.'
      WHERE state='sending' AND started_at<? AND batch_id IN (SELECT id FROM boleto_mail_batches WHERE financial_account_id=?)
    `).run(timestamp()-300_000,account);
    const next=db.prepare(`
      SELECT i.* FROM boleto_mail_items i JOIN boleto_mail_batches b ON b.id=i.batch_id
      WHERE b.financial_account_id=? AND i.state='pending'
        AND NOT EXISTS (SELECT 1 FROM boleto_mail_items active WHERE active.batch_id=b.id AND active.state='sending')
      ORDER BY b.confirmed_at,i.due_date,i.external_payment_id LIMIT 1
    `).get(account);
    if (!next) return null;
    return db.prepare("UPDATE boleto_mail_items SET state='sending',started_at=? WHERE batch_id=? AND external_payment_id=? AND state='pending'")
      .run(timestamp(),next.batch_id,next.external_payment_id).changes ? next : null;
  });
  if (!item) return;
  const finish=(state,note=null)=>db.prepare("UPDATE boleto_mail_items SET state=?,note=? WHERE batch_id=? AND external_payment_id=? AND state='sending'")
    .run(state,note,item.batch_id,item.external_payment_id);
  const row=charges(db,account,item.external_payment_id)[0];
  if (!row || !editableCharge(row) || row.external_payer_id!==item.payer_id ||
      row.customer_name!==item.customer_name || chargeEmail(db,account,row)!==item.recipient) {
    finish('skipped','A cobrança ou o destinatário mudou depois da revisão.');
    return;
  }
  let current;
  try { current=await readChargeBoleto(row,provider); }
  catch (error) {
    finish('skipped',error instanceof FinanceInputError ? error.message : 'O Asaas não confirmou a cobrança. Confira e prepare um novo lote.');
    return;
  }
  if (current.dueDate!==item.due_date || amountCents(current.value)!==item.amount_cents ||
      boletoTone(current.status,current.dueDate)!==item.tone) {
    finish('skipped','Valor, vencimento ou situação mudou no Asaas. Revise a cobrança.');
    return;
  }
  try {
    await sendChargeEmail(db,account,row,'enviar-boleto',item.recipient,mail,{...provider,payment:async()=>current},item.tone);
    finish('sent');
  } catch (error) {
    if (error instanceof BankSlipPdfError) finish('skipped',error.message);
    else finish('review','Entrega não confirmada. Confira antes de reenviar.');
  }
}

export function startBoletoBatchWorker(db,account,provider,mail) {
  if (!provider || !mail) return;
  let working=false;
  const tick=async()=>{
    if (working) return;
    working=true;
    try { await runBoletoBatchItem(db,account,provider,mail); }
    catch (error) { console.warn('Envio de boletos em lote:',error.code ?? error.name); }
    finally { working=false; }
  };
  setInterval(tick,2000).unref();
  void tick();
}
