CREATE TABLE IF NOT EXISTS closing_batch_queue (
  batch_id TEXT PRIMARY KEY REFERENCES issued_batches(id),
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  billing_period TEXT NOT NULL,
  plan_signature TEXT NOT NULL,
  next_at INTEGER NOT NULL,
  lease_token TEXT,
  lease_until INTEGER,
  completed_at INTEGER
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS closing_one_batch_per_account
  ON closing_batch_queue(financial_account_id) WHERE completed_at IS NULL;

CREATE TABLE IF NOT EXISTS closing_batch_items (
  batch_id TEXT NOT NULL REFERENCES closing_batch_queue(batch_id),
  position INTEGER NOT NULL,
  receivable_id TEXT NOT NULL REFERENCES receivables(id),
  payer_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  due_date TEXT NOT NULL,
  result TEXT CHECK (result IN ('issued','review','rejected')),
  rate_retries INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (batch_id,position),
  UNIQUE (batch_id,receivable_id)
) STRICT;
