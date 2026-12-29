import { createHash } from 'node:crypto';
import { asaas, ProviderError } from './providers.mjs';
import { reconcileMonthly } from './reconcile-monthly.mjs';
import { amountCents, billingDueDate, ensureMonthly, productBillingPayer, storePayment, timestamp, today, transaction } from './portfolio.mjs';

const voidStatuses = new Set(['DELETED','CANCELLED','REFUNDED']);
const usedStatuses = `'DELETED','CANCELLED','REFUNDED'`;

const allowedContracts = db => db.prepare('SELECT * FROM contracts WHERE customer_product_id=? ORDER BY start_date DESC');
const eligibleTerms = db => db.prepare(`
  SELECT cp.*,pt.monthly_cents,pt.due_day FROM customer_products cp JOIN product_terms pt ON pt.customer_product_id=cp.id
  JOIN customer_effective_situations cs ON cs.customer_id=cp.customer_id AND cs.allows_billing=1
  WHERE cp.status='active' AND pt.approved=1 AND pt.monthly_cents>0 AND pt.due_day IS NOT NULL
`).all();

export function prepareMonthly(db, period) {
  return transaction(db, () => {
    const contracts = allowedContracts(db);
    let count = 0;
    for (const product of eligibleTerms(db)) {
      const due = billingDueDate(period,product.due_day);
      const history = contracts.all(product.id);
      if (history.length && !history.some(row => row.start_date<=due && (!row.end_date || row.end_date>=due))) continue;
      ensureMonthly(db,product,period);
      count++;
    }
    return count;
  });
}

export function payerFor(db, account, customer, productId) {
  const assigned = productBillingPayer(db,account,productId);
  if (assigned) return assigned.source_status==='active'
    ? {id:assigned.external_payer_id} : {reason:'O pagador deste produto está indisponível no Asaas.'};
  const preferred = db.prepare(`
    SELECT cs.external_id FROM billing_payers bp JOIN customer_sources cs ON
      cs.source='asaas' AND cs.source_account=bp.financial_account_id AND cs.external_id=bp.external_payer_id
      AND cs.customer_id=bp.customer_id AND cs.source_status='active'
    WHERE bp.financial_account_id=? AND bp.customer_id=?
  `).get(account,customer)?.external_id;
  if (preferred) return { id:preferred };
  const rows = db.prepare(`
    SELECT external_id FROM customer_sources WHERE customer_id=? AND source='asaas' AND source_account=? AND source_status='active'
  `).all(customer,account);
  if (rows.length === 1) return { id:rows[0].external_id };
  return { reason:rows.length ? 'Selecione o pagador no cadastro' : 'Sem pagador vinculado no Asaas' };
}

const basePlan = db => db.prepare(`
  SELECT r.*, c.name AS customer_name, p.name AS product_name, cp.status AS product_status, cp.product_id, ct.name AS type_name,
    cs.allows_billing, coalesce(t.approved,0) AS approved, a.state AS attempt_state, a.reference AS attempt_reference,
    b.status AS payment_status, b.payment_method, b.external_id AS payment_external_id, b.id AS payment_id, b.bank_slip_url, b.amount_cents AS payment_amount_cents, b.due_date AS payment_due_date
  FROM receivables r JOIN customers c ON c.id=r.customer_id
  JOIN customer_products cp ON cp.id=r.customer_product_id JOIN products p ON p.id=cp.product_id
  JOIN customer_effective_situations cs ON cs.customer_id=c.id
  JOIN charge_types ct ON ct.code=r.type_code LEFT JOIN product_terms t ON t.customer_product_id=cp.id
  LEFT JOIN issue_attempts a ON a.receivable_id=r.id
  LEFT JOIN payment_items i ON i.receivable_id=r.id AND i.released_at IS NULL
  LEFT JOIN payments b ON b.id=i.payment_id AND b.financial_account_id=?
  WHERE r.billing_period=? ORDER BY lower(c.name),p.name,r.due_date,r.id
`);

function unclassified(db,account,period,customer=null) {
  return db.prepare(`
    SELECT b.*, c.name AS customer_name, pm.description FROM payments b
    JOIN customers c ON c.id=b.customer_id LEFT JOIN payment_metadata pm ON pm.payment_id=b.id
    WHERE b.financial_account_id=? AND (CAST(? AS TEXT) IS NULL OR b.customer_id=?)
      AND (substr(b.due_date,1,7)=? OR substr(b.paid_date,1,7)=?)
      AND b.status NOT IN (${usedStatuses})
      AND NOT EXISTS (SELECT 1 FROM payment_items i WHERE i.payment_id=b.id AND i.released_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM payment_reviews pr WHERE pr.payment_id=b.id)
    ORDER BY lower(c.name), b.due_date, b.external_id
  `).all(account,customer,customer,period,period);
}

function billIdentification(payment) {
  const description = String(payment.description ?? '').normalize('NFD').replace(/\p{Diacritic}/gu,'')
    .toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  const chat = /\batomos *chat\b/.test(description);
  const gestao = /\batomos *gestao\b/.test(description);
  const monthly = /\bmensalidade\b/.test(description);
  const setup = /\b(start|implantacao|setup)\b/.test(description);
  return {product:chat===gestao?null:chat?'chat':'gestao',type:monthly===setup?null:monthly?'monthly':'setup'};
}

function coverage(row,payments,period) {
  const reference = 'carteira:' + row.id;
  const candidates = payments.filter(payment=>{
    const {product,type} = billIdentification(payment);
    return payment.external_reference===reference || ((!product || product===row.product_id) && (!type || type===row.type_code));
  });
  const identified = candidates.filter(payment=>{
    const {product,type} = billIdentification(payment);
    return payment.payment_method==='BOLETO'
      && (payment.external_reference===reference || (payment.due_date.startsWith(period) && product===row.product_id && type===row.type_code));
  });
  return {identified,candidates,uncertain:candidates.length!==identified.length};
}

export async function refreshClosing(db,period,account,provider) {
  if (!provider) throw new Error('Configure o acesso ao Asaas para conferir os boletos.');
  const lastDay = billingDueDate(period,31);
  const payments = await provider.payments({billingType:'BOLETO','dueDate[ge]':period+'-01','dueDate[le]':lastDay});
  if (!Array.isArray(payments) || payments.some(payment=>!payment.id || !payment.customer
    || payment.billingType!=='BOLETO' || !payment.dueDate?.startsWith(period))) {
    throw new Error('A consulta trouxe boletos fora da competência. Atualize a conferência antes de emitir.');
  }
  transaction(db,()=>{
    const payer = db.prepare("SELECT customer_id FROM customer_sources WHERE source='asaas' AND source_account=? AND external_id=?");
    for (const payment of payments) {
      if (!storePayment(db,account,payment,payer.get(account,payment.customer)?.customer_id)) {
        throw new Error('O Asaas retornou um boleto com dados incompletos.');
      }
    }
  });
  prepareMonthly(db,period);
  reconcileMonthly(db,period,account,true);
}

const pendingTermsFilter = `
  FROM customer_products cp LEFT JOIN product_terms pt ON pt.customer_product_id=cp.id
  JOIN customers c ON c.id=cp.customer_id JOIN products p ON p.id=cp.product_id
  JOIN customer_effective_situations cs ON cs.customer_id=cp.customer_id AND cs.allows_billing=1
  WHERE cp.status='active' AND (coalesce(pt.approved,0)=0 OR pt.monthly_cents IS NULL OR pt.due_day IS NULL)
`;

export function reviewTermsList(db) {
  return db.prepare(`
    SELECT cp.id,cp.customer_id,c.name AS customer_name,c.document,p.name,
      pt.plan_name,pt.monthly_cents,pt.setup_cents,pt.due_day,pt.approved
    ${pendingTermsFilter}
    ORDER BY lower(c.name),p.name,cp.id
  `).all();
}

export function closingPaymentDescription(row,period) {
  return `${row.product_name} · ${row.type_name} · ${period}`;
}

export function individualClosingSignature(period,account,row) {
  const details = [period,account,row.id,row.customer_id,row.customer_name,row.product_id,row.product_name,
    row.type_code,row.type_name,row.payer_id,row.amount_cents,row.due_date];
  return 'individual:'+createHash('sha256').update(JSON.stringify(details)).digest('hex');
}

export function closingPlan(db, period, account) {
  const date = today();
  const contracts = allowedContracts(db);
  const waitingForStart = db.prepare(`
    SELECT 1 FROM source_products sp JOIN activation_events ae ON ae.tenant_id=sp.external_id
    WHERE sp.source='atomos_chat' AND sp.customer_product_id=?
      AND NOT EXISTS (
        SELECT 1 FROM receivables r JOIN payment_items i ON i.receivable_id=r.id AND i.released_at IS NULL
        JOIN payments b ON b.id=i.payment_id AND b.financial_account_id=? AND b.external_id IS NOT NULL
        WHERE r.customer_product_id=sp.customer_product_id AND r.type_code='setup' AND b.status NOT IN (${usedStatuses})
      )
  `);
  const unlinked = unclassified(db,account,period);
  const byCustomer = new Map();
  for (const payment of unlinked) {
    if (!byCustomer.has(payment.customer_id)) byCustomer.set(payment.customer_id,[]);
    byCustomer.get(payment.customer_id).push(payment);
  }
  const represented = new Set();
  const items = basePlan(db).all(account,period).map(row => {
    const describe = (state,reason,extra) => ({...row,state,reason,...extra});
    if (row.payment_id) {
      if (voidStatuses.has(row.payment_status)) return describe('blocked','Cobrança anterior cancelada ou estornada. Revise a competência.');
      return describe('issued','Cobrança vinculada',{amount_cents:row.payment_amount_cents,due_date:row.payment_due_date});
    }
    const assigned = productBillingPayer(db,account,row.customer_product_id);
    const sameCustomer = byCustomer.get(row.customer_id) ?? [];
    const otherPayer = assigned?.payer_customer_id && assigned.payer_customer_id!==row.customer_id
      ? (byCustomer.get(assigned.payer_customer_id) ?? []).filter(payment=>payment.external_payer_id===assigned.external_payer_id) : [];
    const {identified,candidates,uncertain} = coverage(row,[...sameCustomer,...otherPayer],period);
    if (identified.length) {
      identified.forEach(payment=>represented.add(payment.id));
      return describe('issued',identified.length===1?'Boleto identificado no Asaas':'Há '+identified.length+' boletos para este produto e tipo',{
        payment_id:identified[0].id,payment_method:identified[0].payment_method,payment_status:identified[0].status,
        amount_cents:identified[0].amount_cents,due_date:identified[0].due_date,
        additional:identified.slice(1),
      });
    }
    if (row.attempt_state === 'sending' || row.attempt_state === 'unknown') return describe('blocked','Aguardando conciliação da emissão');
    if (row.attempt_state === 'done') return describe('blocked','Revise o vínculo da cobrança emitida');
    if (!row.allows_billing) return describe('blocked','Revise a situação do cliente antes de emitir.');
    if (row.product_status !== 'active') return describe('blocked','O produto precisa estar ativo para emitir.');
    if (!row.approved) return describe('blocked','Condições comerciais precisam de revisão',{resolution:'terms'});
    if (row.type_code==='monthly' && waitingForStart.get(row.customer_product_id,account)) {
      return describe('blocked','Emita o Start antes da mensalidade.');
    }
    const history = contracts.all(row.customer_product_id);
    if (history.length && !history.some(item => item.start_date<=row.due_date && (!item.end_date || item.end_date>=row.due_date))) {
      return describe('blocked','Sem contrato vigente no vencimento');
    }
    if (row.due_date < date) return describe('blocked','Vencimento anterior a hoje');
    const payer = payerFor(db,account,row.customer_id,row.customer_product_id);
    if (!payer.id) return describe('blocked',payer.reason,{resolution:'payer'});
    if (uncertain) {
      const own = candidates.filter(payment=>payment.customer_id===row.customer_id);
      return describe('blocked',own.length ? 'Há cobrança do pagador com produto ou tipo a confirmar'
        : 'Há cobrança do pagador designado com produto ou tipo a confirmar.',own.length ? {resolution:'payments',candidates:own} : {});
    }
    return describe('ready',row.attempt_state==='rejected'?'Tentativa anterior recusada':'Pronto para emitir',{ payer_id:payer.id });
  });
  const ready = items.filter(row => row.state === 'ready');
  const signature = createHash('sha256').update(JSON.stringify([period,account,ready.map(row => [row.id,row.payer_id,row.amount_cents,row.due_date])])).digest('hex');
  const missingTerms = db.prepare('SELECT count(*) AS total '+pendingTermsFilter).get().total;
  return {items,ready,signature,missingTerms,unmatched:unlinked.filter(item=>!represented.has(item.id) && item.payment_method==='BOLETO')};
}

function reserve(db,row, account, userId) {
  const reference = 'carteira:' + row.id;
  return db.prepare(`
    INSERT INTO issue_attempts VALUES (?,?,?,?,'sending',?,?)
    ON CONFLICT(receivable_id) DO UPDATE SET financial_account_id=excluded.financial_account_id,
      payer_id=excluded.payer_id,state='sending',updated_at=excluded.updated_at,user_id=excluded.user_id
    WHERE issue_attempts.state='rejected'
    RETURNING reference
  `).get(row.id,account,row.payer_id,reference,timestamp(),userId)?.reference;
}

function finalize(db,row,account,reference,response) {
  if (response.customer !== row.payer_id || response.billingType !== 'BOLETO' || response.externalReference !== reference
    || response.dueDate !== row.due_date || amountCents(response.value) !== row.amount_cents
    || response.deleted || voidStatuses.has(response.status)) {
    throw new Error('Retorno da cobrança diverge dos dados da Carteira');
  }
  transaction(db, () => {
    const paymentId = storePayment(db,account,response,row.customer_id);
    if (!paymentId) throw new Error('Cobrança sem identificador');
    db.prepare('INSERT INTO payment_items VALUES (?,?,?,NULL) ON CONFLICT DO NOTHING').run(paymentId,row.customer_id,row.id);
    const matched = db.prepare('SELECT 1 FROM payment_items WHERE payment_id=? AND receivable_id=? AND released_at IS NULL').get(paymentId,row.id);
    if (!matched) throw new Error('Cobrança em revisão');
    db.prepare("UPDATE issue_attempts SET state='done',updated_at=? WHERE receivable_id=?").run(timestamp(),row.id);
  });
}

const matchesPeriod = (row,period) => row.dueDate?.startsWith(period) || row.paymentDate?.startsWith(period);

function reconcileBeforeIssue(db,account,payments,period,row) {
  return transaction(db, () => {
    const ownerFor = db.prepare("SELECT customer_id FROM customer_sources WHERE source='asaas' AND source_account=? AND external_id=?");
    const remoteIds = new Set();
    for (const payment of payments.filter(item => matchesPeriod(item,period))) {
      const id = storePayment(db,account,payment,ownerFor.get(account,payment.customer)?.customer_id);
      if (id) remoteIds.add(id);
    }
    const match = coverage(row,unclassified(db,account,period).filter(payment=>
      payment.customer_id===row.customer_id || remoteIds.has(payment.id)),period);
    return match.identified.length>0 || match.uncertain;
  });
}

export function issueConfiguration(demo, environment, token=process.env.ASAAS_WRITE_TOKEN) {
  if (demo) {
    return {
      customers: async () => [],
      createCustomer: async body => ({...body,id:'cus_demo_'+body.externalReference.slice(9)}),
      payments: async () => [],
      create: async body => ({...body,id:'demo_' + body.externalReference.slice(9),status:'PENDING'}),
    };
  }
  if (!token) return null;
  return asaas(token,environment);
}

export async function issueClosingItem(db,{row,period,account,userId,provider,hold,recovering=false}) {
  const existing = db.prepare('SELECT * FROM issue_attempts WHERE receivable_id=?').get(row.id);
  const existingMatches = existing?.financial_account_id===account && existing?.payer_id===row.payer_id;
  if (recovering && existing?.state==='done') return {result:existingMatches?'issued':'review'};
  const recoveringAttempt = recovering && existingMatches && ['sending','unknown'].includes(existing.state);
  if (recovering && existing && !existingMatches) return {result:'review'};

  let reference;
  let mayHaveIssued = recoveringAttempt;
  const markAttempt = state => {
    if (reference) db.prepare('UPDATE issue_attempts SET state=?,updated_at=? WHERE receivable_id=?')
      .run(state,timestamp(),row.id);
  };
  try {
    reference = recoveringAttempt ? existing.reference : transaction(db,()=>{
      const candidate = closingPlan(db,period,account).ready.find(item=>item.id===row.id);
      if (!candidate || candidate.payer_id!==row.payer_id || candidate.amount_cents!==row.amount_cents
        || candidate.due_date!==row.due_date || !hold()) return null;
      return reserve(db,row,account,userId);
    });
    if (!reference) return {result:'review'};

    const payers = db.prepare(`
      SELECT external_id FROM customer_sources WHERE source='asaas' AND source_account=? AND customer_id=? AND source_status='active'
    `).all(account,row.customer_id);
    const assigned = productBillingPayer(db,account,row.customer_product_id);
    if (assigned?.source_status==='active' && !payers.some(payer=>payer.external_id===assigned.external_payer_id)) {
      payers.push({external_id:assigned.external_payer_id});
    }
    const remote = [];
    for (const {external_id:id} of payers) {
      const result = await provider.payments({customer:id});
      if (result.some(payment=>payment.customer!==id)) throw new Error('Consulta retornou cobranças de outro pagador');
      remote.push(...result);
    }
    if (!payers.some(item=>item.external_id===row.payer_id)) throw new Error('Pagador mudou após a aprovação');
    if (!hold()) return {result:'review'};

    const exact = remote.filter(payment=>payment.externalReference===reference);
    if (exact.length===1) {
      mayHaveIssued = true;
      finalize(db,row,account,reference,exact[0]);
      return {result:'issued'};
    }
    const previousStart = row.automatic_start && remote.some(payment=>{
      if (payment.deleted || voidStatuses.has(payment.status)) return false;
      const {product,type} = billIdentification(payment);
      return product===row.product_id && type==='setup';
    });
    const covered = reconcileBeforeIssue(db,account,remote,period,row) || previousStart;
    if (recoveringAttempt || exact.length>1) {
      markAttempt('unknown');
      return {result:'review'};
    }
    const current = db.prepare(`
      SELECT r.amount_cents,r.due_date,cp.status,pt.approved,cs.allows_billing
      FROM receivables r JOIN customer_products cp ON cp.id=r.customer_product_id
      JOIN customer_effective_situations cs ON cs.customer_id=r.customer_id
      LEFT JOIN product_terms pt ON pt.customer_product_id=cp.id WHERE r.id=?
    `).get(row.id);
    if (covered || !current?.allows_billing || !current.approved || current.status!=='active'
      || current.amount_cents!==row.amount_cents || current.due_date!==row.due_date || current.due_date<today()
      || payerFor(db,account,row.customer_id,row.customer_product_id).id!==row.payer_id) {
      db.prepare("DELETE FROM issue_attempts WHERE receivable_id=? AND state='sending'").run(row.id);
      return {result:'review'};
    }
    if (!hold()) return {result:'review'};
    mayHaveIssued = true;
    const returned = await provider.create({
      customer:row.payer_id,billingType:'BOLETO',value:row.amount_cents/100,dueDate:row.due_date,
      description:closingPaymentDescription(row,period),externalReference:reference,
    });
    if (!hold()) return {result:'review'};
    finalize(db,row,account,reference,returned);
    return {result:'issued'};
  } catch (error) {
    if (!hold()) return {result:'review'};
    if (error instanceof ProviderError && (error.status===429 || (error.status===403 && error.rateResetSeconds>0))) {
      if (!recoveringAttempt) markAttempt('rejected');
      const delay = Math.max(30,Number.isFinite(error.rateResetSeconds)?Math.ceil(error.rateResetSeconds):0)*1000;
      return {delay,limited:true,result:recoveringAttempt?'review':'rejected'};
    }
    const rejected = !mayHaveIssued || (!recoveringAttempt && error instanceof ProviderError && [400,401,403,422].includes(error.status));
    markAttempt(rejected?'rejected':'unknown');
    return {result:rejected?'rejected':'review'};
  }
}
