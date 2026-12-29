CREATE TABLE IF NOT EXISTS collection_rules (
  financial_account_id TEXT PRIMARY KEY REFERENCES financial_accounts(id),
  steps TEXT NOT NULL,
  active_from TEXT,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS collection_deliveries (
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  external_payment_id TEXT NOT NULL,
  scheduled_on TEXT NOT NULL,
  due_date TEXT NOT NULL,
  profile TEXT NOT NULL,
  offset_days INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','sending','sent','skipped','review')),
  customer_name TEXT NOT NULL,
  recipient TEXT,
  note TEXT,
  started_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (financial_account_id,external_payment_id,scheduled_on)
) STRICT;

CREATE INDEX IF NOT EXISTS collection_deliveries_queue
  ON collection_deliveries(financial_account_id,state,scheduled_on);
