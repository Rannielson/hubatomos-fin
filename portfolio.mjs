import { randomUUID } from 'node:crypto';

export const timestamp = () => Date.now();
const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Recife', year: 'numeric', month: '2-digit', day: '2-digit' });
export const localDate = instant => calendar.format(instant);
export const today = () => localDate(new Date());
export const currentPeriod = () => today().slice(0, 7);
export function dateOnly(value) {
  if (typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value+'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0,10)===value ? value : null;
}

export function previousPeriod(period) {
  const [year, month] = period.split('-').map(Number);
  return new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7);
}
export const amountCents = (amount) => typeof amount === 'number' && Number.isFinite(amount) ? Math.round(amount * 100) : null;
export const digits = (value) => String(value ?? '').replace(/\D/g, '');
export const documentNumber = (value) => {
  const doc = digits(value);
  return /^(\d{11}|\d{14})$/.test(doc) && !/^(\d)\1+$/.test(doc) ? doc : null;
};

export function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function billingDueDate(period, dueDay) {
  const [year, month] = period.split('-').map(Number);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return period + '-' + String(Math.min(dueDay, last)).padStart(2, '0');
}

export function financialId(environment, account = process.env.ASAAS_ACCOUNT_ID || 'principal') {
  return environment + ':' + account;
}

export function productBillingPayer(db,account,productId) {
  return db.prepare(`
    SELECT pb.external_payer_id,cs.customer_id AS payer_customer_id,cs.display_name,cs.source_status,cp.customer_id
    FROM product_billing_payers pb JOIN customer_products cp ON cp.id=pb.customer_product_id
    LEFT JOIN customer_sources cs ON cs.source='asaas' AND cs.source_account=pb.financial_account_id
      AND cs.external_id=pb.external_payer_id
    WHERE pb.financial_account_id=? AND pb.customer_product_id=?
  `).get(account,productId);
}

function delegatedPaymentCustomer(db,account,payment,value) {
  if (!payment.externalReference || payment.billingType!=='BOLETO') return null;
  return db.prepare(`
    SELECT r.customer_id FROM issue_attempts a JOIN receivables r ON r.id=a.receivable_id
    JOIN product_billing_payers bp ON bp.customer_product_id=r.customer_product_id
      AND bp.financial_account_id=a.financial_account_id AND bp.external_payer_id=a.payer_id
    WHERE a.reference=? AND a.financial_account_id=? AND a.payer_id=? AND r.due_date=? AND r.amount_cents=?
  `).get(payment.externalReference,account,payment.customer,payment.dueDate,value)?.customer_id ?? null;
}

export function storePayment(db, account, payment, customerId) {
  const value = amountCents(payment.value) ?? 0;
  if (!payment.id || !payment.customer || !payment.dueDate || value <= 0) return null;
  const delegated = delegatedPaymentCustomer(db,account,payment,value);
  const saved = db.prepare(`
    INSERT INTO payments
      (id,financial_account_id,customer_id,external_payer_id,external_id,external_reference,payment_method,status,amount_cents,due_date,paid_date,bank_slip_url)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(financial_account_id, external_id) DO UPDATE SET
      customer_id=CASE WHEN CAST(? AS TEXT) IS NOT NULL
        AND payments.external_payer_id=excluded.external_payer_id
        AND NOT EXISTS (SELECT 1 FROM payment_items WHERE payment_id=payments.id)
        AND NOT EXISTS (SELECT 1 FROM payment_reviews WHERE payment_id=payments.id)
        THEN excluded.customer_id ELSE coalesce(payments.customer_id,excluded.customer_id) END,
      external_reference=excluded.external_reference,
      status=excluded.status, amount_cents=excluded.amount_cents, due_date=excluded.due_date,
      paid_date=excluded.paid_date, bank_slip_url=excluded.bank_slip_url, payment_method=excluded.payment_method
    RETURNING id
  `).get(randomUUID(), account, delegated ?? customerId ?? null, payment.customer, payment.id,
    payment.externalReference || null, payment.billingType, payment.deleted ? 'DELETED' : payment.status,
    value, payment.dueDate, payment.paymentDate || null, payment.bankSlipUrl || null, delegated);
  db.prepare(`
    INSERT INTO payment_metadata VALUES (?,?) ON CONFLICT(payment_id) DO UPDATE SET description=excluded.description
  `).run(saved.id,String(payment.description ?? '').slice(0,500));
  storePaymentCashDetails(db,saved.id,payment);
  storePaymentCollectionDates(db,saved.id,payment);
  if ((!payment.deleted && payment.object==='payment') || payment.subscription || payment.installment) {
    const kind=payment.subscription ? 'assinaturas' : payment.installment ? 'parceladas' : 'avulsas';
    db.prepare(`
      INSERT INTO payment_charge_types (payment_id,kind) VALUES (?,?)
      ON CONFLICT(payment_id) DO UPDATE SET kind=excluded.kind
    `).run(saved.id,kind);
  }
  return saved.id;
}

export function storePaymentCashDetails(db,id,payment) {
  const credited = dateOnly(payment.creditDate);
  const estimated = dateOnly(payment.estimatedCreditDate);
  const net = amountCents(payment.netValue);
  if (!credited && !estimated && !(net!==null && net>=0)) return;
  db.prepare(`
    INSERT INTO payment_cash_details VALUES (?,?,?,?) ON CONFLICT(payment_id) DO UPDATE SET
      credited_on=coalesce(excluded.credited_on,payment_cash_details.credited_on),
      estimated_on=coalesce(excluded.estimated_on,payment_cash_details.estimated_on),
      net_cents=coalesce(excluded.net_cents,payment_cash_details.net_cents)
  `).run(id,credited,estimated,net!==null && net>=0 ? net : null);
}

export function storePaymentCollectionDates(db,id,payment) {
  const originalDue=dateOnly(payment.originalDueDate);
  const paid=dateOnly(payment.clientPaymentDate);
  if (!originalDue && !paid) return false;
  db.prepare(`
    INSERT INTO payment_collection_dates (payment_id,original_due_date,client_paid_date) VALUES (?,?,?)
    ON CONFLICT (payment_id) DO UPDATE SET
      original_due_date=coalesce(excluded.original_due_date,payment_collection_dates.original_due_date),
      client_paid_date=coalesce(excluded.client_paid_date,payment_collection_dates.client_paid_date)
  `).run(id,originalDue,paid);
  return true;
}

const dashboardChargeStatuses = "('RECEIVED','CONFIRMED','RECEIVED_IN_CASH','PENDING','OVERDUE','AWAITING_RISK_ANALYSIS')";

export function dashboardChargesOn(db, account, date) {
  return dashboardChargeRows(db,'',
    'b.financial_account_id=? AND b.due_date=? AND b.status IN '+dashboardChargeStatuses,[account,date]);
}

export const dashboardDateBases = {padrao:'Crédito e vencimento',pagamento:'Pagamento',vencimento:'Vencimento'};
export const dashboardPaymentMethods = {'':'Todos os meios',BOLETO:'Somente boletos'};

export function dashboardChargeFilters(params, period) {
  const from=params.get('periodo_de') || '';
  const to=params.get('periodo_ate') || '';
  const custom=Boolean(from || to);
  const basis=params.get('data_base') || 'padrao';
  const method=params.get('meio') || '';
  const validDate=value=>dateOnly(value) && value>='1900-01-01' && value<='2199-12-31';
  const validRange=!custom || (validDate(from) && validDate(to) && from<=to);
  const error=!validRange ? 'Informe as duas datas do período, da mais antiga até a mais recente.'
    : !Object.hasOwn(dashboardDateBases,basis) || !Object.hasOwn(dashboardPaymentMethods,method) ? 'Selecione filtros válidos.' : '';
  return {
    from:validDate(from)?from:'',to:validDate(to)?to:'',custom:custom && validRange,
    start:custom && validRange?from:period+'-01',end:custom && validRange?to:billingDueDate(period,31),
    basis:Object.hasOwn(dashboardDateBases,basis)?basis:'padrao',
    method:Object.hasOwn(dashboardPaymentMethods,method)?method:'',error,
  };
}

const dashboardLedger = `WITH period_bounds AS (
  SELECT CAST(? AS TEXT) AS first,CAST(? AS TEXT) AS last,CAST(? AS TEXT) AS today,
    CAST(? AS TEXT) AS basis,CAST(? AS TEXT) AS method
), dated_charges AS (
  SELECT p.id,p.amount_cents,bounds.first,bounds.last,
    CASE
      WHEN bounds.basis='vencimento' THEN p.due_date
      WHEN bounds.basis='pagamento' THEN coalesce(dates.client_paid_date,p.paid_date)
      WHEN p.status='RECEIVED' THEN cash.credited_on
      WHEN p.status='CONFIRMED' THEN p.paid_date
      ELSE p.due_date
    END AS metric_date,
    CASE
      WHEN p.status='RECEIVED' OR (bounds.basis<>'padrao' AND p.status IN ('RECEIVED_IN_CASH','DUNNING_RECEIVED')) THEN 'received'
      WHEN p.status='CONFIRMED' THEN 'confirmed'
      WHEN bounds.basis<>'pagamento' THEN CASE
        WHEN p.status='OVERDUE' THEN 'overdue'
        WHEN p.status IN ('PENDING','AWAITING_RISK_ANALYSIS') THEN
          CASE WHEN p.due_date<bounds.today THEN 'overdue' ELSE 'pending' END
      END
    END AS metric
  FROM payments p LEFT JOIN payment_cash_details cash ON cash.payment_id=p.id
  LEFT JOIN payment_collection_dates dates ON dates.payment_id=p.id
  CROSS JOIN period_bounds bounds
  WHERE p.financial_account_id=? AND (bounds.method='' OR p.payment_method=bounds.method)
), charge_metrics AS (
  SELECT id,amount_cents,metric,metric_date FROM dated_charges
  WHERE metric_date BETWEEN first AND last AND metric IS NOT NULL
)`;

const dashboardLedgerParams=(account,period,filters)=>[
  filters?.start ?? period+'-01',filters?.end ?? billingDueDate(period,31),today(),
  filters?.basis ?? 'padrao',filters?.method ?? '',account,
];

export const dashboardMetrics=['received','confirmed','pending','overdue','total'];

export function dashboardMetricCharges(db,account,period,kind,filters) {
  if (!dashboardMetrics.includes(kind)) return [];
  return dashboardChargeRows(db,dashboardLedger,kind==='total' ? 'metric.metric IS NOT NULL' : 'metric.metric=?',
    [...dashboardLedgerParams(account,period,filters),...(kind==='total' ? [] : [kind])],true);
}

function dashboardChargeRows(db,prefix,where,params,metric=false) {
  const rows = db.prepare(`${prefix}
    SELECT b.id,b.customer_id,b.external_id,coalesce(c.name,payer.display_name) AS customer_name,
      b.amount_cents,b.status,b.payment_method,pm.description,p.name AS product,ct.name AS nature
      ${metric ? ',metric.metric,metric.metric_date AS date' : ''}
    FROM payments b
    ${metric ? 'JOIN charge_metrics metric ON metric.id=b.id' : ''}
    LEFT JOIN customers c ON c.id=b.customer_id
    LEFT JOIN customer_sources payer ON payer.source='asaas' AND payer.source_account=b.financial_account_id
      AND payer.external_id=b.external_payer_id
    LEFT JOIN payment_metadata pm ON pm.payment_id=b.id
    LEFT JOIN payment_items i ON i.payment_id=b.id AND i.released_at IS NULL
    LEFT JOIN receivables r ON r.id=i.receivable_id
    LEFT JOIN customer_products cp ON cp.id=r.customer_product_id
    LEFT JOIN products p ON p.id=cp.product_id
    LEFT JOIN charge_types ct ON ct.code=r.type_code
    WHERE ${where}
    ORDER BY ${metric ? 'metric.metric_date DESC,' : ''}lower(coalesce(c.name,payer.display_name,'')),b.id,p.name,ct.name
  `).all(...params);
  const payments = new Map();
  for (const {product,nature,...row} of rows) {
    if (!payments.has(row.id)) payments.set(row.id,{...row,products:new Set(),types:new Set()});
    const item = payments.get(row.id);
    if (product) item.products.add(product);
    if (nature) item.types.add(nature);
  }
  return [...payments.values()];
}

export function getDashboard(db, period, account, chargeFilters) {
  const active = db.prepare(`
    SELECT count(*) AS count FROM customer_effective_situations WHERE allows_billing=1
  `).get().count;
  const unlinked = db.prepare(`
    SELECT count(*) AS count FROM customer_sources
    WHERE source IN ('atomos_chat','atomos_gestao') AND customer_id IS NULL AND source_status='active'
  `).get().count;
  const tickets = db.prepare(`
    WITH active_terms AS (
      SELECT cp.customer_id, cp.product_id, pt.monthly_cents
      FROM customer_products cp LEFT JOIN product_terms pt ON pt.customer_product_id=cp.id
      JOIN customer_effective_situations cs ON cs.customer_id=cp.customer_id AND cs.allows_billing=1
      WHERE cp.status='active'
    ), per_customer AS (
      SELECT product_id, customer_id, sum(monthly_cents) AS monthly_cents
      FROM active_terms GROUP BY product_id,customer_id HAVING count(*)=count(monthly_cents)
    ), overall AS (
      SELECT customer_id, sum(monthly_cents) AS monthly_cents
      FROM active_terms GROUP BY customer_id HAVING count(*)=count(monthly_cents)
    )
    SELECT p.id,p.name,
      (SELECT count(DISTINCT at.customer_id) FROM active_terms at WHERE at.product_id=p.id) AS total,
      count(pc.customer_id) AS covered, coalesce(sum(pc.monthly_cents),0) AS amount
    FROM products p LEFT JOIN per_customer pc ON pc.product_id=p.id GROUP BY p.id
    UNION ALL SELECT '', 'Geral', (SELECT count(DISTINCT customer_id) FROM active_terms),
      count(customer_id),coalesce(sum(monthly_cents),0) FROM overall
  `).all();

  const money = db.prepare(`${dashboardLedger}
    SELECT coalesce(sum(amount_cents) FILTER(WHERE metric='received'),0) AS received,
      coalesce(sum(amount_cents) FILTER(WHERE metric='confirmed'),0) AS confirmed,
      coalesce(sum(amount_cents) FILTER(WHERE metric='pending'),0) AS pending,
      coalesce(sum(amount_cents) FILTER(WHERE metric='overdue'),0) AS overdue
    FROM charge_metrics
  `).get(...dashboardLedgerParams(account,period,chargeFilters));
  money.total = money.received + money.confirmed + money.pending + money.overdue;
  const daily = db.prepare(`
    SELECT due_date AS date,sum(amount_cents) AS amount FROM payments
    WHERE financial_account_id=? AND due_date BETWEEN ? AND ?
      AND status IN ${dashboardChargeStatuses}
    GROUP BY due_date ORDER BY due_date
  `).all(account,period+'-01',billingDueDate(period,31));
  const sync=db.prepare('SELECT * FROM sync_runs').all();
  return { active, unlinked, tickets, money, daily, sync, paymentsSyncedAt:sync.find(row=>row.source===account)?.completed_at };
}

export function customersList(db, account) {
  return db.prepare(`
    SELECT c.*,coalesce(billing.situation,'unlinked') AS financial_situation,
      coalesce(billing.selection,'auto') AS financial_selection,billing.cancellation_date,billing.cancellation_reason,
      count(cp.id) AS product_count,
      sum(CASE WHEN cp.status='active' THEN 1 ELSE 0 END) AS active_count,
      (SELECT string_agg(name, ',') FROM (
        SELECT DISTINCT pp.name FROM customer_products links JOIN products pp ON pp.id=links.product_id
        WHERE links.customer_id=c.id ORDER BY pp.name
      ) AS product_labels) AS product_names,
      sum(CASE WHEN cp.status='active' THEN pt.monthly_cents END) AS monthly
    FROM customers c JOIN customer_products cp ON cp.customer_id=c.id
    LEFT JOIN customer_financial_situations billing ON billing.customer_id=c.id AND billing.financial_account_id=?
    JOIN products p ON cp.product_id=p.id LEFT JOIN product_terms pt ON pt.customer_product_id=cp.id
    GROUP BY c.id,billing.situation,billing.selection,billing.cancellation_date,billing.cancellation_reason ORDER BY lower(c.name),c.id
  `).all(account);
}

export function customerDetail(db, id) {
  const customer = db.prepare('SELECT c.*,cs.situation,cs.cancellation_date,cs.cancellation_reason FROM customers c JOIN customer_effective_situations cs ON cs.customer_id=c.id WHERE c.id=?').get(id);
  if (!customer) return null;
  return {
    customer,
    sources: db.prepare('SELECT * FROM customer_sources WHERE customer_id=? ORDER BY source').all(id),
    payers: db.prepare(`
      SELECT * FROM customer_sources WHERE source='asaas' AND customer_id=? AND source_status='active'
    `).all(id),
    products: db.prepare(`
      SELECT cp.*,p.name,pt.plan_name,pt.monthly_cents,pt.setup_cents,pt.due_day,pt.term_months,pt.approved
      FROM customer_products cp JOIN products p ON p.id=cp.product_id LEFT JOIN product_terms pt ON pt.customer_product_id=cp.id
      WHERE cp.customer_id=? ORDER BY p.name,cp.id
    `).all(id),
    contracts: db.prepare(`
      SELECT ct.*,s.status AS signature_status,s.completed_at AS signature_completed_at
      FROM contracts ct JOIN customer_products cp ON cp.id=ct.customer_product_id
      LEFT JOIN contract_signatures s ON s.id=(
        SELECT latest.id FROM contract_signatures latest WHERE latest.contract_id=ct.id
        ORDER BY latest.created_at DESC,latest.id DESC LIMIT 1
      )
      WHERE cp.customer_id=? ORDER BY ct.start_date DESC,ct.id
    `).all(id),
    payments: db.prepare(`
      SELECT b.*, rv.type_code, rv.billing_period, cp.product_id, p.name AS product_name, pr.note, pm.description,
        cd.original_due_date, cd.client_paid_date
      FROM payments b LEFT JOIN payment_items pi ON pi.payment_id=b.id AND pi.released_at IS NULL
      LEFT JOIN receivables rv ON rv.id=pi.receivable_id LEFT JOIN customer_products cp ON cp.id=rv.customer_product_id
      LEFT JOIN products p ON p.id=cp.product_id LEFT JOIN payment_reviews pr ON pr.payment_id=b.id
      LEFT JOIN payment_metadata pm ON pm.payment_id=b.id
      LEFT JOIN payment_collection_dates cd ON cd.payment_id=b.id
      WHERE b.customer_id=? ORDER BY b.due_date DESC,b.id
    `).all(id),
    obligations: db.prepare('SELECT * FROM receivables WHERE customer_id=? ORDER BY due_date DESC').all(id),
  };
}

export function bindGestao(db, externalId, customerId, document) {
  return transaction(db, () => {
    const source = db.prepare("SELECT * FROM customer_sources WHERE source='atomos_gestao' AND source_account='' AND external_id=?").get(externalId);
    if (!source || source.customer_id) throw new Error('Empresa já conciliada ou indisponível.');
    let id = customerId;
    if (!id) {
      const doc = documentNumber(document);
      if (!doc) throw new Error('Informe o CPF ou CNPJ para criar o cadastro.');
      if (db.prepare('SELECT 1 FROM customers WHERE document=?').get(doc)) throw new Error('Esse documento já existe. Vincule a empresa ao cliente cadastrado.');
      id = randomUUID();
      db.prepare('INSERT INTO customers VALUES (?,?,?)').run(id,source.display_name,doc);
    }
    if (!db.prepare('SELECT 1 FROM customers WHERE id=?').get(id)) throw new Error('Cliente inválido.');
    db.prepare("UPDATE customer_sources SET customer_id=? WHERE source='atomos_gestao' AND external_id=?").run(id,externalId);
    addSourceProduct(db,'atomos_gestao',externalId,id,'gestao',source.source_status);
    return id;
  });
}

export function addSourceProduct(db, source, externalId, customerId, product, status) {
  const current = db.prepare('SELECT customer_product_id AS id FROM source_products WHERE source=? AND external_id=?').get(source, externalId);
  if (current) {
    db.prepare('UPDATE customer_products SET status=? WHERE id=?').run(status,current.id);
    return current.id;
  }
  const id = randomUUID();
  db.prepare('INSERT INTO customer_products VALUES (?,?,?,?)').run(id,customerId,product,status);
  db.prepare('INSERT INTO source_products VALUES (?,?,?)').run(source,externalId,id);
  return id;
}

export function ensureMonthly(db, product, period) {
  const due = billingDueDate(period, product.due_day);
  const contract = db.prepare(`
    SELECT id FROM contracts WHERE customer_product_id=? AND start_date<=? AND (end_date IS NULL OR end_date>=?)
    ORDER BY start_date DESC LIMIT 1
  `).get(product.id,due,due);
  db.prepare(`
    INSERT INTO receivables (id,customer_id,customer_product_id,contract_id,type_code,billing_period,due_date,amount_cents)
    VALUES (?,?,?,?,'monthly',?,?,?) ON CONFLICT DO NOTHING
  `).run(randomUUID(),product.customer_id,product.id,contract?.id ?? null,period,due,product.monthly_cents);
  db.prepare(`
    UPDATE receivables SET due_date=?, amount_cents=?, contract_id=?
    WHERE customer_product_id=? AND billing_period=? AND type_code='monthly'
      AND id NOT IN (SELECT receivable_id FROM payment_items)
      AND id NOT IN (SELECT receivable_id FROM issue_attempts)
      AND id NOT IN (SELECT receivable_id FROM manual_receivables)
  `).run(due,product.monthly_cents,contract?.id ?? null,product.id,period);
}
