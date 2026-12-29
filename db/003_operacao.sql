CREATE TABLE IF NOT EXISTS sync_runs (
  source TEXT PRIMARY KEY,
  completed_at INTEGER NOT NULL,
  period TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS source_products (
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  customer_product_id TEXT NOT NULL UNIQUE REFERENCES customer_products(id),
  PRIMARY KEY (source, external_id)
) STRICT;

CREATE TABLE IF NOT EXISTS payment_reviews (
  payment_id TEXT PRIMARY KEY REFERENCES payments(id),
  note TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS issue_attempts (
  receivable_id TEXT PRIMARY KEY REFERENCES receivables(id),
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  payer_id TEXT NOT NULL,
  reference TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('sending','unknown','rejected','done')),
  updated_at INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id)
) STRICT;

CREATE TABLE IF NOT EXISTS issued_batches (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  submitted_at INTEGER NOT NULL,
  planned INTEGER NOT NULL,
  issued INTEGER NOT NULL DEFAULT 0,
  review INTEGER NOT NULL DEFAULT 0,
  rejected INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE INDEX IF NOT EXISTS payment_month ON payments(due_date, paid_date);
CREATE INDEX IF NOT EXISTS customer_sources_customer ON customer_sources(customer_id);
CREATE INDEX IF NOT EXISTS receivables_period ON receivables(billing_period);
CREATE UNIQUE INDEX IF NOT EXISTS payment_reference ON payments(financial_account_id, external_reference)
  WHERE external_reference LIKE 'carteira:%';
INSERT OR IGNORE INTO products VALUES ('chat','ÁtomosChat'), ('gestao','ÁtomosGestão');

CREATE TABLE IF NOT EXISTS product_terms (
  customer_product_id TEXT PRIMARY KEY REFERENCES customer_products(id),
  plan_name TEXT,
  monthly_cents INTEGER CHECK (monthly_cents >= 0),
  setup_cents INTEGER CHECK (setup_cents >= 0),
  due_day INTEGER CHECK (due_day BETWEEN 1 AND 31),
  term_months INTEGER CHECK (term_months >= 1),
  approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0,1))
) STRICT;

CREATE TABLE IF NOT EXISTS payment_metadata (
  payment_id TEXT PRIMARY KEY REFERENCES payments(id),
  description TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS billing_payers (
  customer_id TEXT NOT NULL REFERENCES customers(id),
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  external_payer_id TEXT NOT NULL,
  PRIMARY KEY (customer_id, financial_account_id)
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS start_receivable ON receivables(contract_id) WHERE type_code='setup' AND contract_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS activation_webhook_config (
  id INTEGER PRIMARY KEY CHECK (id=1),
  secret TEXT NOT NULL,
  last_test_at INTEGER
) STRICT;

CREATE TABLE IF NOT EXISTS activation_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL UNIQUE,
  company_name TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('pending','prepared','covered')),
  detail TEXT NOT NULL,
  received_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS customer_situation_changes (
  id INTEGER PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  situation TEXT NOT NULL CHECK (situation IN ('active','delinquent','suspended','trial','cancelled')),
  cancellation_date TEXT,
  cancellation_reason TEXT,
  changed_by INTEGER NOT NULL REFERENCES users(id),
  changed_at INTEGER NOT NULL,
  CHECK (
    (situation='cancelled' AND cancellation_date IS NOT NULL AND cancellation_reason IS NOT NULL AND length(trim(cancellation_reason))>0)
    OR (situation<>'cancelled' AND cancellation_date IS NULL AND cancellation_reason IS NULL)
  )
) STRICT;

CREATE INDEX IF NOT EXISTS customer_situation_history ON customer_situation_changes(customer_id,id DESC);

CREATE VIEW IF NOT EXISTS customer_effective_situations AS
WITH calendar AS (
  SELECT date('now','-3 hours') AS day
), overdue AS (
  SELECT r.customer_id,min(b.due_date) AS oldest
  FROM payments b JOIN payment_items i ON i.payment_id=b.id AND i.released_at IS NULL
  JOIN receivables r ON r.id=i.receivable_id JOIN customer_products cp ON cp.id=r.customer_product_id
  CROSS JOIN calendar
  WHERE cp.status='active' AND b.status IN ('PENDING','OVERDUE') AND b.due_date<calendar.day
  GROUP BY r.customer_id
), products_status AS (
  SELECT customer_id, max(CASE WHEN status='active' THEN 1 ELSE 0 END) AS has_active, max(CASE WHEN status='suspended' THEN 1 ELSE 0 END) AS has_suspended,
    max(CASE WHEN status='trial' THEN 1 ELSE 0 END) AS has_trial, max(CASE WHEN status='cancelled' THEN 1 ELSE 0 END) AS has_cancelled
  FROM customer_products GROUP BY customer_id
), ranked AS (
  SELECT c.id AS customer_id,coalesce(ps.has_active,0) AS has_active,ch.cancellation_date,ch.cancellation_reason,
    CASE
      WHEN ch.situation IN ('suspended','trial','cancelled') THEN ch.situation
      WHEN ps.has_active=1 AND date(od.oldest,'+16 days')<=calendar.day THEN 'suspended'
      WHEN ch.situation='delinquent' THEN 'delinquent'
      WHEN ps.has_active=1 AND (od.oldest IS NOT NULL OR EXISTS (
        SELECT 1 FROM customer_sources cs WHERE cs.customer_id=c.id AND cs.source='atomos_chat'
          AND cs.source_status='active' AND cs.billing_status='delinquent'
      )) THEN 'delinquent'
      WHEN ps.has_active=1 THEN 'active'
      WHEN ps.has_suspended=1 THEN 'suspended'
      WHEN ps.has_trial=1 THEN 'trial'
      WHEN ps.has_cancelled=1 THEN 'cancelled'
      ELSE 'trial'
    END AS situation
  FROM customers c LEFT JOIN products_status ps ON ps.customer_id=c.id
  LEFT JOIN customer_situation_changes ch ON ch.id=(
    SELECT max(history.id) FROM customer_situation_changes history WHERE history.customer_id=c.id
  )
  LEFT JOIN overdue od ON od.customer_id=c.id CROSS JOIN calendar
)
SELECT *, CASE WHEN has_active=1 AND situation IN ('active','delinquent') THEN 1 ELSE 0 END AS allows_billing FROM ranked;
