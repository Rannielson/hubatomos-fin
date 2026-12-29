import { BankSlipPdfError,boletoTone,chargeEmail,charges,editableCharge,readChargeBoleto,sendChargeEmail } from './charges.mjs';
import { FinanceInputError } from './finance.mjs';
import { dateOnly,localDate,timestamp,transaction } from './portfolio.mjs';

export const collectionRulePath='/cobrancas/regua';
export const collectionProfiles={
  new:{name:'Histórico inicial',criteria:'Menos de 3 pagamentos registrados.',icon:'users',steps:[-2,0,3]},
  timely:{name:'Em dia',criteria:'Nenhum atraso nos pagamentos analisados.',icon:'check',steps:[-2,3]},
  occasional:{name:'Atraso ocasional',criteria:'1 pagamento após o vencimento.',icon:'wallet',steps:[-3,0,3,7]},
  recurring:{name:'Atraso recorrente',criteria:'2 ou mais pagamentos após o vencimento.',icon:'alert',steps:[-3,0,2,5,10]},
};
const clock=new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Recife',hour:'2-digit',hourCycle:'h23'});
const paid=new Set(['RECEIVED','RECEIVED_IN_CASH','DUNNING_RECEIVED','CONFIRMED']);
const clientKey=row=>row.customer_id ? 'client:'+row.customer_id : 'asaas:'+row.external_payer_id;

function shiftDate(day,offset) {
  const date=new Date(day+'T12:00:00Z');
  date.setUTCDate(date.getUTCDate()+offset);
  return date.toISOString().slice(0,10);
}

export function collectionRule(db,account) {
  const row=db.prepare('SELECT steps,active_from,updated_at FROM collection_rules WHERE financial_account_id=?').get(account);
  return {
    steps:row ? JSON.parse(row.steps) : Object.fromEntries(Object.entries(collectionProfiles).map(([key,profile])=>[key,profile.steps])),
    activeFrom:row?.active_from ?? null,revision:row?.updated_at ?? 0,
  };
}

export function saveCollectionRule(db,{account,form,available,now=new Date()}) {
  return transaction(db,()=>{
    const rule=collectionRule(db,account);
    if (!form || form.get('revision')!==String(rule.revision)) throw new FinanceInputError('A régua mudou. Confira a versão atual antes de salvar.');
    const action=form.get('action');
    if (action==='save') {
      const profile=form.get('profile');
      if (!Object.hasOwn(collectionProfiles,profile)) throw new FinanceInputError('Perfil indisponível.');
      const offsets=form.getAll('offset').filter(value=>value.trim());
      if (offsets.length>12 || offsets.some(value=>!/^[-+]?\d{1,2}$/.test(value) || Number(value)<-30 || Number(value)>90) ||
          new Set(offsets.map(Number)).size!==offsets.length) {
        throw new FinanceInputError('Informe até 12 dias distintos, entre 30 dias antes e 90 dias depois do vencimento.');
      }
      rule.steps[profile]=offsets.map(Number).sort((a,b)=>a-b);
    } else if (action==='activate') {
      if (!available || !Object.values(rule.steps).some(steps=>steps.length)) {
        throw new FinanceInputError('Configure as etapas e a integração de envio antes de ativar a régua.');
      }
      rule.activeFrom ||= localDate(now);
    } else if (action==='pause') rule.activeFrom=null;
    else throw new FinanceInputError('Ação indisponível.');
    db.prepare(`
      INSERT INTO collection_rules (financial_account_id,steps,active_from,updated_at) VALUES (?,?,?,?)
      ON CONFLICT (financial_account_id) DO UPDATE SET steps=excluded.steps,active_from=excluded.active_from,updated_at=excluded.updated_at
    `).run(account,JSON.stringify(rule.steps),rule.activeFrom,Math.max(timestamp(),rule.revision+1));
    return action;
  });
}

function classify(rows) {
  const history=new Map();
  for (const row of rows) {
    if (!paid.has(row.status) || !row.paid_date || !row.due_date) continue;
    const key=clientKey(row);
    const dates=history.get(key) ?? [];
    dates.push(row);
    history.set(key,dates);
  }
  const profiles=new Map();
  for (const [key,dates] of history) {
    dates.sort((a,b)=>b.paid_date.localeCompare(a.paid_date) || b.due_date.localeCompare(a.due_date) || a.external_id.localeCompare(b.external_id));
    const sample=dates.slice(0,6);
    const late=sample.filter(row=>row.paid_date>row.due_date).length;
    profiles.set(key,sample.length<3 ? 'new' : late===0 ? 'timely' : late===1 ? 'occasional' : 'recurring');
  }
  return profiles;
}

function collectionHistory(db,account,ids=[]) {
  const rows=db.prepare(`
    SELECT p.customer_id,p.external_payer_id,p.external_id,p.status,
      coalesce(d.client_paid_date,p.paid_date) AS paid_date,
      coalesce(d.original_due_date,p.due_date) AS due_date
    FROM payments p LEFT JOIN payment_collection_dates d ON d.payment_id=p.id
    WHERE p.financial_account_id=? AND (d.client_paid_date IS NOT NULL OR p.paid_date IS NOT NULL)
      ${ids.length?`AND p.customer_id IN (${ids.map(()=>'?').join(',')})`:''}
  `).all(account,...ids);
  return classify(rows);
}

export function customerCollectionProfiles(db,account,customerIds) {
  const ids=[...new Set(customerIds)];
  if (!ids.length) return new Map();
  const profiles=collectionHistory(db,account,ids);
  return new Map(ids.map(id=>[id,profiles.get(clientKey({customer_id:id})) ?? 'new']));
}

export function collectionPlan(db,account,rule,{start,end=start,demo=false}) {
  const rows=charges(db,account);
  const classification=collectionHistory(db,account);
  const customersByProfile=Object.fromEntries(Object.keys(collectionProfiles).map(key=>[key,[]]));
  const clients=new Map();
  const recipients=new Map();
  const events=[];
  for (const row of rows) {
    if (!editableCharge(row) || !dateOnly(row.due_date)) continue;
    const key=clientKey(row);
    const profile=classification.get(key) ?? 'new';
    let customer=clients.get(key);
    if (!customer) {
      customer={id:row.customer_id,name:row.customer_name,payer:row.external_payer_id,open:0};
      clients.set(key,customer);
      customersByProfile[profile].push(customer);
    }
    customer.open++;
    for (const offset of rule.steps[profile]) {
      const date=shiftDate(row.due_date,offset);
      if (date<start || date>end) continue;
      const recipientKey=key+':'+row.external_payer_id;
      if (!recipients.has(recipientKey)) recipients.set(recipientKey,demo?'financeiro@example.test':chargeEmail(db,account,row));
      events.push({row,profile,offset,date,recipient:recipients.get(recipientKey)});
    }
  }
  events.sort((a,b)=>a.date.localeCompare(b.date) || a.row.customer_name.localeCompare(b.row.customer_name));
  return {customersByProfile,events};
}

export function collectionOverview(db,account,now=new Date(),demo=false) {
  const rule=collectionRule(db,account);
  const date=localDate(now);
  // Keep today's unsent events visible while the daily run is still in progress.
  const plan=collectionPlan(db,account,rule,{start:date,end:shiftDate(date,6),demo});
  const log=db.prepare(`
    SELECT * FROM collection_deliveries WHERE financial_account_id=?
    ORDER BY updated_at DESC,external_payment_id LIMIT 30
  `).all(account);
  const counted=db.prepare(`
    SELECT external_payment_id,scheduled_on,state FROM collection_deliveries
    WHERE financial_account_id=? AND scheduled_on>=? AND scheduled_on<=?
  `).all(account,date,shiftDate(date,6));
  const existing=new Set(counted.filter(row=>row.state!=='pending').map(row=>row.external_payment_id+'|'+row.scheduled_on));
  const schedule=plan.events.filter(event=>!existing.has(event.row.external_id+'|'+event.date));
  const customersByProfile=plan.customersByProfile;
  const counts=Object.fromEntries(Object.entries(customersByProfile).map(([profile,customers])=>{
    customers.sort((a,b)=>a.name.localeCompare(b.name,'pt-BR'));
    return [profile,customers.length];
  }));
  return {rule,counts,customersByProfile,events:schedule,log,date};
}

function scheduleToday(db,account,date) {
  const rule=collectionRule(db,account);
  if (!rule.activeFrom || date<rule.activeFrom) return;
  const {events}=collectionPlan(db,account,rule,{start:date});
  transaction(db,()=>{
    const fresh=collectionRule(db,account);
    if (fresh.revision!==rule.revision) return;
    const insert=db.prepare(`
      INSERT INTO collection_deliveries (financial_account_id,external_payment_id,scheduled_on,due_date,profile,offset_days,state,customer_name,recipient,note,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (financial_account_id,external_payment_id,scheduled_on) DO NOTHING
    `);
    for (const {row,profile,offset,recipient} of events) {
      insert.run(account,row.external_id,date,row.due_date,profile,offset,recipient?'pending':'skipped',
        row.customer_name,recipient || null,recipient?null:'Cadastro sem e-mail financeiro.',timestamp());
    }
  });
}

export async function runCollectionDelivery(db,{account,provider,mail,now=new Date(),scan=true}) {
  const date=localDate(now);
  const rule=collectionRule(db,account);
  if (!rule.activeFrom || date<rule.activeFrom || Number(clock.format(now))<9) return false;
  if (scan) scheduleToday(db,account,date);
  const item=transaction(db,()=>{
    if (!collectionRule(db,account).activeFrom) return null;
    db.prepare(`
      UPDATE collection_deliveries SET state='review',note='Envio interrompido. Confira a entrega.',updated_at=?
      WHERE financial_account_id=? AND state='sending' AND started_at<?
    `).run(timestamp(),account,timestamp()-300_000);
    db.prepare(`
      UPDATE collection_deliveries SET state='skipped',note='Janela de envio encerrada.',updated_at=?
      WHERE financial_account_id=? AND state='pending' AND scheduled_on<?
    `).run(timestamp(),account,date);
    const next=db.prepare(`
      SELECT * FROM collection_deliveries d WHERE financial_account_id=? AND scheduled_on=? AND state='pending'
        AND NOT EXISTS (SELECT 1 FROM collection_deliveries active WHERE active.financial_account_id=d.financial_account_id AND active.state='sending')
      ORDER BY external_payment_id LIMIT 1
    `).get(account,date);
    if (!next) return null;
    db.prepare(`
      UPDATE collection_deliveries SET state='sending',started_at=?,updated_at=?
      WHERE financial_account_id=? AND external_payment_id=? AND scheduled_on=?
    `).run(timestamp(),timestamp(),account,next.external_payment_id,date);
    return next;
  });
  if (!item) return false;
  const finish=(state,note=null)=>db.prepare(`
    UPDATE collection_deliveries SET state=?,note=?,updated_at=?
    WHERE financial_account_id=? AND external_payment_id=? AND scheduled_on=? AND state='sending'
  `).run(state,note,timestamp(),account,item.external_payment_id,date);
  const row=charges(db,account,item.external_payment_id)[0];
  if (!row || !editableCharge(row) || row.due_date!==item.due_date || chargeEmail(db,account,row)!==item.recipient) {
    finish('skipped','A cobrança ou o destinatário mudou.');
    return true;
  }
  let payment;
  try { payment=await readChargeBoleto(row,provider); }
  catch (error) {
    finish('skipped',error instanceof FinanceInputError ? error.message : 'O Asaas não confirmou a cobrança.');
    return true;
  }
  const fresh=collectionRule(db,account);
  if (!fresh.activeFrom) {
    finish('pending');
    return true;
  }
  if (fresh.revision!==rule.revision || payment.dueDate!==row.due_date || !fresh.steps[item.profile].includes(item.offset_days)) {
    finish('skipped','A régua ou o vencimento mudou antes do envio.');
    return true;
  }
  try {
    await sendChargeEmail(db,account,row,'enviar-boleto',item.recipient,mail,{...provider,payment:async()=>payment},boletoTone(payment.status,payment.dueDate,date));
    finish('sent');
  } catch (error) {
    if (error instanceof BankSlipPdfError) finish('skipped',error.message);
    else finish('review','Entrega não confirmada. Confira antes de reenviar.');
  }
  return true;
}

export function startCollectionRule(db,account,provider,mail) {
  if (!provider || !mail) return;
  let busy=false;
  let lastScan=0;
  async function tick() {
    if (busy) return;
    busy=true;
    const scan=timestamp()-lastScan>=60_000;
    try {
      await runCollectionDelivery(db,{account,provider,mail,scan});
      if (scan) lastScan=timestamp();
    } catch(error) {
      console.warn('Régua de cobrança:',error.code ?? error.name);
    } finally { busy=false; }
  }
  setInterval(tick,5000).unref();
  void tick();
}
