import { randomUUID } from 'node:crypto';
import { billingDueDate,dateOnly,storePayment,timestamp,today,transaction } from './portfolio.mjs';
import { recordPaymentObservation } from './payment-observations.mjs';
import { mirrorAsaasPayer } from './customer-profile.mjs';

const activeCharges = "('PENDING','OVERDUE','CONFIRMED','RECEIVED','RECEIVED_IN_CASH','AWAITING_RISK_ANALYSIS')";
export const monthOffset = (period, offset) => {
  const [year,month] = period.split('-').map(Number);
  return new Date(Date.UTC(year,month-1+offset,1)).toISOString().slice(0,7);
};
export const validPeriod = value => /^\d{4}-(0[1-9]|1[0-2])$/.test(value ?? '') && value >= '1900-01' && value <= '2199-12';

export const dashboardPayableMetrics=['due-today','paid','late','payable-total'];

export function dashboardPayables(db,account,period,date=today()) {
  const first=period+'-01', last=billingDueDate(period,31);
  const todayInPeriod=date.startsWith(period+'-');
  const rows=db.prepare(`
    SELECT p.id,p.description,p.supplier,p.category,p.amount_cents,coalesce(p.paid_date,p.due_date) AS date,
      c.name AS center,pr.name AS product,
      CASE WHEN p.paid_date IS NOT NULL THEN 'paid'
        WHEN p.due_date<? THEN 'late' WHEN p.due_date=? THEN 'due-today' ELSE 'upcoming' END AS metric
    FROM payables p JOIN cost_centers c ON c.id=p.center_id AND c.financial_account_id=p.financial_account_id
    LEFT JOIN products pr ON pr.id=c.product_id
    WHERE p.financial_account_id=? AND (coalesce(p.paid_date,p.due_date) BETWEEN ? AND ?
      OR (CAST(? AS INTEGER)=1 AND p.paid_date IS NULL AND p.due_date<?))
    ORDER BY coalesce(p.paid_date,p.due_date) DESC,lower(p.supplier),p.id
  `).all(date,date,account,first,last,todayInPeriod?1:0,first);
  const money={'due-today':0,paid:0,late:0,'payable-total':0,upcoming:0};
  for (const row of rows) {
    money[row.metric]+=row.amount_cents;
    money['payable-total']+=row.amount_cents;
  }
  return {money,rows,todayInPeriod};
}

export function financeCenters(db,account) {
  return db.prepare(`
    SELECT 'produto-'||id AS id,name,id AS product_id FROM products
    UNION ALL SELECT id,name,product_id FROM cost_centers WHERE financial_account_id=? AND product_id IS NULL
    ORDER BY name
  `).all(account);
}

export class FinanceInputError extends Error {}
const ensure = (condition,message) => { if (!condition) throw new FinanceInputError(message); };
const field = (form,key) => (form.get(key) ?? '').trim();

export function manageExpense(db,{account,environment,userId,form}) {
  const action = field(form,'action');
  if (action==='reopen' || action==='paid') {
    const id=field(form,'id');
    return transaction(db,()=>{
      if (action==='reopen') {
        const result=db.prepare('UPDATE payables SET paid_date=NULL WHERE id=? AND financial_account_id=? AND paid_date IS NOT NULL').run(id,account);
        ensure(result.changes,'Esta conta já está aberta ou está indisponível.');
        db.prepare('DELETE FROM payable_payment_details WHERE payable_id=?').run(id);
      } else {
        const date=dateOnly(field(form,'paid'));
        const paymentAccount=field(form,'payment_account');
        const observation=field(form,'observation');
        ensure(date && date<=today(),'Informe uma data de pagamento até hoje.');
        ensure(paymentAccount && paymentAccount.length<=120,'Informe a conta usada no pagamento, com até 120 caracteres.');
        ensure(observation.length<=500,'A observação deve ter até 500 caracteres.');
        const result=db.prepare('UPDATE payables SET paid_date=? WHERE id=? AND financial_account_id=? AND paid_date IS NULL')
          .run(date,id,account);
        ensure(result.changes,'Esta conta já foi baixada ou está indisponível.');
        db.prepare('INSERT INTO payable_payment_details VALUES (?,?,?)').run(id,paymentAccount,observation || null);
      }
      return id;
    });
  }
  if (action==='center') {
    const name = field(form,'name');
    ensure(name && name.length<=100,'Informe um nome de até 100 caracteres.');
    return transaction(db,()=>{
      ensure(!financeCenters(db,account).some(center=>center.name.toLowerCase()===name.toLowerCase()),'Já existe um centro de custo com esse nome.');
      const accountId = account.slice(environment.length+1);
      db.prepare('INSERT INTO financial_accounts VALUES (?,?,?) ON CONFLICT DO NOTHING').run(account,environment,accountId);
      db.prepare('INSERT INTO cost_centers VALUES (?,?,?,NULL)').run(randomUUID(),account,name);
      return null;
    });
  }
  ensure(['new','edit'].includes(action),'Operação inválida.');
  const supplier = field(form,'supplier');
  const description = field(form,'description');
  const category = field(form,'category');
  const competence = field(form,'competence');
  const due = dateOnly(field(form,'due'));
  const raw = field(form,'amount');
  ensure(supplier && supplier.length<=160 && description && description.length<=240 && category && category.length<=100,
    'Preencha fornecedor, descrição e categoria.');
  ensure(due && validPeriod(competence),'Informe a competência e o vencimento.');
  ensure(/^\d{1,8}([,.]\d{1,2})?$/.test(raw),'Informe o valor no formato 1234,56.');
  const amount = Math.round(Number(raw.replace(',','.'))*100);
  ensure(amount>0,'O valor precisa ser maior que zero.');
  const center = financeCenters(db,account).find(item=>item.id===field(form,'center'));
  ensure(center,'Selecione um centro de custo.');
  return transaction(db,()=>{
    db.prepare('INSERT INTO financial_accounts VALUES (?,?,?) ON CONFLICT DO NOTHING').run(account,environment,account.slice(environment.length+1));
    const id = action==='edit' ? field(form,'id') : randomUUID();
    let centerId = center.id;
    if (center.product_id) {
      centerId = db.prepare('SELECT id FROM cost_centers WHERE financial_account_id=? AND product_id=?').get(account,center.product_id)?.id ?? randomUUID();
      db.prepare('INSERT INTO cost_centers VALUES (?,?,?,?) ON CONFLICT DO NOTHING').run(centerId,account,center.name,center.product_id);
      centerId = db.prepare('SELECT id FROM cost_centers WHERE financial_account_id=? AND product_id=?').get(account,center.product_id).id;
    }
    if (action==='edit') {
      const result=db.prepare(`UPDATE payables SET center_id=?,supplier=?,description=?,category=?,competence=?,due_date=?,amount_cents=?
        WHERE id=? AND financial_account_id=? AND paid_date IS NULL`).run(centerId,supplier,description,category,competence,due,amount,id,account);
      ensure(result.changes,'Reabra a conta para editar seus dados.');
    } else {
      db.prepare('INSERT INTO payables VALUES (?,?,?,?,?,?,?,?,?,NULL,?,?)')
        .run(id,account,centerId,supplier,description,category,competence,due,amount,userId,timestamp());
    }
    return id;
  });
}

export const payable = (db,account,id) => db.prepare(`
  SELECT p.*,c.name AS center,c.product_id,d.payment_account,d.observation
  FROM payables p JOIN cost_centers c ON c.id=p.center_id
  LEFT JOIN payable_payment_details d ON d.payable_id=p.id
  WHERE p.financial_account_id=? AND p.id=?
`).get(account,id);
export const expenseFiles = (db,id) => db.prepare('SELECT id,name,size_bytes FROM payable_files WHERE payable_id=? ORDER BY created_at,id').all(id);

export async function refreshFinanceReceipts(db,account,environment,provider) {
  ensure(provider,'Configure a credencial de leitura do Asaas.');
  const startedAt=timestamp();
  const [rows,payers]=await Promise.all([provider.payments({}),provider.customers?.({}) ?? []]).catch(()=>{
    throw new FinanceInputError('O Asaas não respondeu. Tente atualizar novamente.');
  });
  const present=new Set(rows.map(row=>row.id));
  const removed=[];
  const known=db.prepare("SELECT external_id FROM payments WHERE financial_account_id=? AND status<>'DELETED'").all(account);
  for (const {external_id} of known) {
    if (present.has(external_id)) continue;
    try {
      rows.push(await provider.payment(external_id));
    } catch (error) {
      if (error.status!==404) throw new FinanceInputError('O Asaas não confirmou todas as cobranças. Tente atualizar novamente.');
      removed.push(external_id);
    }
  }
  return transaction(db,()=>{
    db.prepare('INSERT INTO financial_accounts VALUES (?,?,?) ON CONFLICT DO NOTHING').run(account,environment,account.slice(environment.length+1));
    for (const row of payers) mirrorAsaasPayer(db,account,row);
    const owner=db.prepare("SELECT customer_id FROM customer_sources WHERE source='asaas' AND source_account=? AND external_id=?");
    const updated=db.prepare("SELECT DISTINCT payment_external_id FROM asaas_webhook_events WHERE financial_account_id=? AND received_at>=? AND event_type LIKE 'PAYMENT%'");
    const newer=new Set(updated.all(account,startedAt).map(row=>row.payment_external_id));
    const remove=db.prepare("UPDATE payments SET status='DELETED' WHERE financial_account_id=? AND external_id=?");
    let count=0;
    for (const row of rows) {
      if (newer.has(row.id) || !row.id || !row.customer || !row.dueDate) continue;
      if (recordPaymentObservation(db,account,row.id,startedAt) && storePayment(db,account,row,owner.get(account,row.customer)?.customer_id)) count++;
    }
    for (const id of removed) if (!newer.has(id) && recordPaymentObservation(db,account,id,startedAt)) remove.run(account,id);
    db.prepare('INSERT INTO sync_runs VALUES (?,?,?) ON CONFLICT(source) DO UPDATE SET completed_at=excluded.completed_at,period=excluded.period')
      .run(account,timestamp(),today().slice(0,7));
    return count;
  });
}

export async function readAttachmentForm(req) {
  const type = req.headers['content-type'] ?? '';
  ensure(type.startsWith('multipart/form-data;'),'Selecione um arquivo para anexar.');
  const max = 12*1024*1024;
  const buffers = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    ensure(size<=max+64*1024,'Envie até 12 MB por envio.');
    buffers.push(chunk);
  }
  const form = await new Response(Buffer.concat(buffers),{headers:{'Content-Type':type}}).formData()
    .catch(()=>{ throw new FinanceInputError('Não foi possível ler os anexos.'); });
  return form;
}

export async function attachExpenseFiles(db,req,id,userId) {
  const form = await readAttachmentForm(req);
  const max = 12*1024*1024;
  const files = form.getAll('files').filter(file=>file instanceof File && file.name && file.size>0);
  ensure(files.length && files.length<=10 && files.reduce((sum,file)=>sum+file.size,0)<=max,'Selecione até 10 arquivos, somando até 12 MB.');
  const content = await Promise.all(files.map(async file=>({
    name:file.name.split(/[/\\]/).at(-1).replace(/[\x00-\x1f\x7f]/g,'').slice(0,180) || 'Anexo',
    size:file.size,data:Buffer.from(await file.arrayBuffer()).toString('base64'),
  })));
  transaction(db,()=>{
    const insert=db.prepare('INSERT INTO payable_files VALUES (?,?,?,?,?,?,?)');
    for (const file of content) insert.run(randomUUID(),id,file.name,file.size,file.data,userId,timestamp());
  });
}

function receiptRows(db,account,start,end) {
  return db.prepare(`
    SELECT b.*,detail.credited_on,detail.estimated_on,detail.net_cents,coalesce(c.name,s.display_name) AS customer_name,
      m.description,
      n.access_key AS note_key,n.number AS note_number,n.competence AS note_competence,
      n.amount_cents AS note_amount_cents,n.pdf_base64 IS NOT NULL AS note_has_pdf
    FROM payments b LEFT JOIN payment_cash_details detail ON detail.payment_id=b.id
    LEFT JOIN customers c ON c.id=b.customer_id
    LEFT JOIN customer_sources s ON s.source='asaas' AND s.source_account=b.financial_account_id AND s.external_id=b.external_payer_id
    LEFT JOIN fiscal_notes n ON n.financial_account_id=b.financial_account_id AND n.payment_id=b.id
    LEFT JOIN payment_metadata m ON m.payment_id=b.id
    WHERE b.financial_account_id=? AND b.status IN ${activeCharges}
      AND (b.due_date BETWEEN ? AND ? OR b.paid_date BETWEEN ? AND ? OR detail.credited_on BETWEEN ? AND ?
        OR detail.estimated_on BETWEEN ? AND ? OR b.status='CONFIRMED')
  `).all(account,start,end,start,end,start,end,start,end);
}

function allocatedAmounts(items,value) {
  const sum=items.reduce((total,row)=>total+(row.item_amount ?? 0),0);
  let allotted=0;
  return items.map((row,index)=>{
    const amount=index===items.length-1 ? value-allotted : Math.floor(value*row.item_amount/sum);
    allotted+=amount;
    return amount;
  });
}

export function cashFlow(db,account,period,now=today(),center,detailDate) {
  const start=period+'-01';
  const end=billingDueDate(period,31);
  const rows=db.prepare(`
    SELECT p.*,c.name AS center,c.product_id FROM payables p JOIN cost_centers c ON c.id=p.center_id
    WHERE p.financial_account_id=? AND (p.due_date BETWEEN ? AND ? OR p.paid_date BETWEEN ? AND ?
      OR (p.paid_date IS NULL AND p.due_date<? AND p.due_date<?))
    ORDER BY p.due_date,p.id
  `).all(account,start,end,start,end,start,now).filter(row=>!center || (center.product_id ? row.product_id===center.product_id : row.center_id===center.id));
  const dates=Array.from({length:Number(end.slice(-2))},(_,i)=>({
    date:billingDueDate(period,i+1),received:0,incoming:0,paid:0,outgoing:0,receipts:0,expenses:0,
  }));
  const at = date => date?.startsWith(period+'-') ? dates[Number(date.slice(8,10))-1] : null;
  const selected=at(detailDate);
  const details=selected ? {day:selected,entries:[],exits:[]} : null;
  function record(date,kind,row,amount,carried=false) {
    date[kind]+=amount;
    const isEntry=kind==='received' || kind==='incoming';
    date[isEntry?'receipts':'expenses']++;
    if (date===selected) details[isEntry?'entries':'exits'].push({row,kind,amount,carried});
  }
  const totals={overdue:0,due:0,overdueBefore:0,carried:0,overdueReceipts:0,confirmationWithoutDate:0};
  let receipts = receiptRows(db,account,start,end);
  if (center) {
    const byPayment=new Map();
    if (center.product_id) {
      const ids=new Set(receipts.map(row=>row.id));
      for (const item of db.prepare(`
        SELECT i.payment_id,r.amount_cents AS item_amount,cp.product_id FROM payment_items i
        JOIN payments b ON b.id=i.payment_id JOIN receivables r ON r.id=i.receivable_id
        JOIN customer_products cp ON cp.id=r.customer_product_id
        WHERE b.financial_account_id=? AND i.released_at IS NULL ORDER BY i.payment_id,r.id
      `).all(account)) {
        if (!ids.has(item.payment_id)) continue;
        if (!byPayment.has(item.payment_id)) byPayment.set(item.payment_id,[]);
        byPayment.get(item.payment_id).push(item);
      }
    }
    receipts=receipts.flatMap(row=>{
      const items=byPayment.get(row.id);
      if (!items?.some(item=>item.product_id===center.product_id)) return [];
      const share=value=>allocatedAmounts(items,value)
        .reduce((total,amount,index)=>total+(items[index].product_id===center.product_id?amount:0),0);
      return [{...row,amount_cents:share(row.amount_cents),net_cents:row.net_cents==null?null:share(row.net_cents)}];
    });
  }
  for (const row of receipts) {
    let day,kind;
    if (row.status==='RECEIVED' || row.status==='RECEIVED_IN_CASH') {
      day=at(row.credited_on || row.paid_date);
      kind='received';
    } else if (row.status==='CONFIRMED') {
      if (!row.estimated_on || row.estimated_on<now) totals.confirmationWithoutDate+=row.net_cents ?? row.amount_cents;
      else day=at(row.estimated_on);
      kind='incoming';
    } else {
      if (row.status==='OVERDUE' || row.due_date<now) {
        if (at(row.due_date)) totals.overdueReceipts+=row.amount_cents;
        continue;
      }
      day=at(row.due_date);
      kind='incoming';
    }
    if (day) {
      record(day,kind,row,row.status==='RECEIVED_IN_CASH' ? row.amount_cents : row.net_cents ?? row.amount_cents);
    }
  }
  for (const row of rows) {
    if (row.paid_date) {
      const day=at(row.paid_date);
      if (day) record(day,'paid',row,row.amount_cents);
      continue;
    }
    if (row.due_date<now) {
      if (at(row.due_date)) totals.overdue+=row.amount_cents;
      if (row.due_date<start) totals.overdueBefore+=row.amount_cents;
      const day=at(now);
      if (day) {
        record(day,'outgoing',row,row.amount_cents,true);
        totals.carried+=row.amount_cents;
      }
    } else {
      const day=at(row.due_date);
      if (day) {
        record(day,'outgoing',row,row.amount_cents);
        totals.due+=row.amount_cents;
      }
    }
  }
  let accumulated=0;
  const monthly={received:0,incoming:0,paid:0,outgoing:0};
  for (const day of dates) {
    for (const key of Object.keys(monthly)) monthly[key]+=day[key];
    day.net=day.received+day.incoming-day.paid-day.outgoing;
    accumulated+=day.net;
    day.accumulated=accumulated;
  }
  return { dates,totals,monthly,net:accumulated,details,
    receipts:receipts.filter(row=>[row.credited_on,row.estimated_on,row.paid_date,row.due_date].some(at))
      .sort((a,b)=>a.due_date.localeCompare(b.due_date)),
    rows:rows.filter(row=>at(row.due_date) || at(row.paid_date) || (!row.paid_date && period===now.slice(0,7))) };
}

export function incomeStatement(db,account,period,range,center) {
  const first=monthOffset(period,1-range);
  const last=billingDueDate(period,31);
  const months=new Map(Array.from({length:range},(_,i)=>[monthOffset(first,i),{revenue:0,expenses:0}]));
  const comparison=center ? [] : financeCenters(db,account).map(item=>({
    ...item,months:new Map([...months.keys()].map(key=>[key,{revenue:0,expenses:0}])),
    revenue:0,expenses:0,charges:new Set(),categories:new Map(),
  }));
  const byCenter=new Map(comparison.map(item=>[item.product_id ? 'produto-'+item.product_id : item.id,item]));
  const payments=db.prepare(`
    SELECT b.id,b.due_date,b.amount_cents,r.billing_period,r.amount_cents AS item_amount,cp.product_id
    FROM payments b LEFT JOIN payment_items i ON i.payment_id=b.id AND i.released_at IS NULL
    LEFT JOIN receivables r ON r.id=i.receivable_id LEFT JOIN customer_products cp ON cp.id=r.customer_product_id
    WHERE b.financial_account_id=? AND b.status IN ${activeCharges} AND
      (b.due_date BETWEEN ? AND ? OR EXISTS (SELECT 1 FROM payment_items pi JOIN receivables rr ON rr.id=pi.receivable_id
       WHERE pi.payment_id=b.id AND pi.released_at IS NULL AND rr.billing_period BETWEEN ? AND ?))
    ORDER BY b.id,r.id
  `).all(account,first+'-01',last,first,period);
  const grouped=new Map();
  for (const row of payments) {
    if (!grouped.has(row.id)) grouped.set(row.id,[]);
    grouped.get(row.id).push(row);
  }
  let unclassified=0;
  for (const group of grouped.values()) {
    const allocations=allocatedAmounts(group,group[0].amount_cents);
    group.forEach((row,index)=>{
      const age=row.billing_period ?? row.due_date.slice(0,7);
      const amount=allocations[index];
      if (center && (!center.product_id || center.product_id!==row.product_id)) return;
      if (months.has(age)) months.get(age).revenue+=amount;
      const segment=byCenter.get('produto-'+row.product_id);
      if (segment?.months.has(age)) {
        segment.months.get(age).revenue+=amount;
        segment.revenue+=amount;
        segment.charges.add(row.id);
      }
      if (!row.product_id && !center && age===period) unclassified+=amount;
    });
  }
  const expenses=db.prepare(`
    SELECT p.id,p.description,p.supplier,p.category,p.competence,p.amount_cents,c.id AS center_id,c.product_id,c.name AS center
    FROM payables p JOIN cost_centers c ON c.id=p.center_id
    WHERE p.financial_account_id=? AND p.competence BETWEEN ? AND ?
    ORDER BY lower(p.category),lower(p.description),p.id
  `).all(account,first,period).filter(row=>!center || (center.product_id ? center.product_id===row.product_id : center.id===row.center_id));
  const categories=new Map();
  for (const row of expenses) {
    const month=months.get(row.competence);
    if (month) month.expenses+=row.amount_cents;
    const segment=byCenter.get(row.product_id ? 'produto-'+row.product_id : row.center_id);
    if (segment?.months.has(row.competence)) {
      segment.months.get(row.competence).expenses+=row.amount_cents;
      segment.expenses+=row.amount_cents;
      const key=row.category.toLowerCase();
      if (!segment.categories.has(key)) {
        segment.categories.set(key,{name:row.category,total:0,months:new Map()});
      }
      const category=segment.categories.get(key);
      category.total+=row.amount_cents;
      category.months.set(row.competence,(category.months.get(row.competence) ?? 0)+row.amount_cents);
    }
    if (row.competence!==period) continue;
    const key=row.category.toLowerCase();
    if (!categories.has(key)) categories.set(key,{name:row.category,total:0,rows:[]});
    const category=categories.get(key);
    category.total+=row.amount_cents;
    category.rows.push(row);
  }
  return {months:[...months],current:months.get(period),categories:[...categories.values()].sort((a,b)=>b.total-a.total),unclassified,comparison};
}
