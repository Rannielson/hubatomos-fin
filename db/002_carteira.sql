CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  document TEXT UNIQUE,
  CHECK (document IS NULL OR (length(document) IN (11, 14) AND document NOT GLOB '*[^0-9]*'))
) STRICT;

CREATE TABLE IF NOT EXISTS financial_accounts (
  id TEXT PRIMARY KEY,
  environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
  external_id TEXT NOT NULL,
  UNIQUE (environment, external_id)
) STRICT;

CREATE TABLE IF NOT EXISTS customer_sources (
  source TEXT NOT NULL CHECK (source IN ('atomos_chat', 'atomos_gestao', 'asaas')),
  source_account TEXT NOT NULL DEFAULT '',
  external_id TEXT NOT NULL,
  customer_id TEXT REFERENCES customers(id),
  display_name TEXT NOT NULL,
  source_status TEXT,
  billing_status TEXT,
  synchronized_at INTEGER NOT NULL,
  PRIMARY KEY (source, source_account, external_id)
) STRICT;

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
) STRICT;

CREATE TABLE IF NOT EXISTS customer_products (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  status TEXT NOT NULL CHECK (status IN ('active', 'trial', 'suspended', 'cancelled')),
  UNIQUE (id, customer_id)
) STRICT;

CREATE TABLE IF NOT EXISTS contracts (
  id TEXT PRIMARY KEY,
  customer_product_id TEXT NOT NULL REFERENCES customer_products(id),
  renewed_from TEXT UNIQUE,
  plan_name TEXT,
  start_date TEXT NOT NULL,
  end_date TEXT,
  monthly_amount_cents INTEGER CHECK (monthly_amount_cents >= 0),
  setup_amount_cents INTEGER CHECK (setup_amount_cents >= 0),
  due_day INTEGER CHECK (due_day BETWEEN 1 AND 31),
  signed_document_key TEXT,
  CHECK (end_date IS NULL OR end_date >= start_date),
  CHECK (renewed_from IS NULL OR renewed_from <> id),
  UNIQUE (id, customer_product_id),
  FOREIGN KEY (renewed_from, customer_product_id) REFERENCES contracts(id, customer_product_id)
) STRICT;

CREATE TABLE IF NOT EXISTS charge_types (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
) STRICT;

INSERT OR IGNORE INTO charge_types VALUES ('setup', 'Start'), ('monthly', 'Mensalidade');

CREATE TABLE IF NOT EXISTS receivables (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  customer_product_id TEXT NOT NULL,
  contract_id TEXT,
  type_code TEXT NOT NULL REFERENCES charge_types(code),
  billing_period TEXT NOT NULL CHECK (billing_period GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' AND substr(billing_period, 6, 2) BETWEEN '01' AND '12'),
  due_date TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  UNIQUE (id, customer_id),
  FOREIGN KEY (customer_product_id, customer_id) REFERENCES customer_products(id, customer_id),
  FOREIGN KEY (contract_id, customer_product_id) REFERENCES contracts(id, customer_product_id)
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS monthly_receivable
  ON receivables (customer_product_id, billing_period) WHERE type_code = 'monthly';

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  customer_id TEXT REFERENCES customers(id),
  external_payer_id TEXT NOT NULL,
  external_id TEXT,
  external_reference TEXT,
  payment_method TEXT NOT NULL,
  status TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  due_date TEXT NOT NULL,
  paid_date TEXT,
  bank_slip_url TEXT,
  UNIQUE (financial_account_id, external_id),
  UNIQUE (id, customer_id)
) STRICT;

CREATE TABLE IF NOT EXISTS payment_items (
  payment_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  receivable_id TEXT NOT NULL,
  released_at INTEGER,
  PRIMARY KEY (payment_id, receivable_id),
  FOREIGN KEY (payment_id, customer_id) REFERENCES payments(id, customer_id),
  FOREIGN KEY (receivable_id, customer_id) REFERENCES receivables(id, customer_id)
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS one_payment_per_receivable
  ON payment_items (receivable_id) WHERE released_at IS NULL;

CREATE TABLE IF NOT EXISTS commission_rules (
  id TEXT PRIMARY KEY,
  beneficiary_id TEXT NOT NULL,
  product_id TEXT NOT NULL REFERENCES products(id),
  type_code TEXT NOT NULL REFERENCES charge_types(code),
  fixed_cents INTEGER CHECK (fixed_cents >= 0),
  percentage_bps INTEGER CHECK (percentage_bps BETWEEN 0 AND 10000),
  valid_from TEXT NOT NULL,
  valid_until TEXT,
  CHECK ((fixed_cents IS NULL) <> (percentage_bps IS NULL)),
  CHECK (valid_until IS NULL OR valid_until > valid_from),
  UNIQUE (beneficiary_id, product_id, type_code, valid_from)
) STRICT;

CREATE TABLE IF NOT EXISTS commissions (
  payment_id TEXT NOT NULL,
  receivable_id TEXT NOT NULL,
  rule_id TEXT NOT NULL REFERENCES commission_rules(id),
  base_amount_cents INTEGER NOT NULL CHECK (base_amount_cents >= 0),
  earned_amount_cents INTEGER NOT NULL CHECK (earned_amount_cents >= 0),
  earned_at INTEGER NOT NULL,
  PRIMARY KEY (payment_id, receivable_id, rule_id),
  FOREIGN KEY (payment_id, receivable_id) REFERENCES payment_items(payment_id, receivable_id)
) STRICT;
