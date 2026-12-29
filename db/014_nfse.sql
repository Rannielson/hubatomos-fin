CREATE TABLE IF NOT EXISTS fiscal_notes (
  access_key TEXT PRIMARY KEY,
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  payment_id TEXT NOT NULL REFERENCES payments(id),
  number TEXT NOT NULL,
  competence TEXT NOT NULL,
  issued_on TEXT NOT NULL,
  service_code TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  origin TEXT NOT NULL CHECK (origin IN ('imported','sefin','demo')),
  xml_base64 TEXT NOT NULL,
  pdf_base64 TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (financial_account_id,payment_id)
) STRICT;

CREATE TABLE IF NOT EXISTS fiscal_rules (
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  customer_product_id TEXT NOT NULL REFERENCES customer_products(id),
  service_code TEXT NOT NULL,
  nbs TEXT NOT NULL,
  active INTEGER NOT NULL CHECK (active IN (0,1)),
  enabled_at INTEGER NOT NULL,
  updated_by INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (financial_account_id,customer_product_id)
) STRICT;

CREATE TABLE IF NOT EXISTS fiscal_jobs (
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  external_payment_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','review','sending','authorized','skipped')),
  next_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  detail TEXT,
  dps_id TEXT UNIQUE,
  signed_dps TEXT,
  PRIMARY KEY (financial_account_id,external_payment_id)
) STRICT;

CREATE INDEX IF NOT EXISTS fiscal_jobs_pending ON fiscal_jobs(financial_account_id,state,next_at);
