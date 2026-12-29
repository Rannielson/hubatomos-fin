CREATE TABLE IF NOT EXISTS boleto_mail_batches (
  id TEXT PRIMARY KEY,
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  list_url TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  confirmed_at INTEGER
) STRICT;

CREATE TABLE IF NOT EXISTS boleto_mail_items (
  batch_id TEXT NOT NULL REFERENCES boleto_mail_batches(id) ON DELETE CASCADE,
  external_payment_id TEXT NOT NULL,
  payer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  recipient TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  due_date TEXT NOT NULL,
  tone TEXT NOT NULL CHECK (tone IN ('overdue','reminder')),
  state TEXT NOT NULL CHECK (state IN ('ready','blocked','pending','sending','sent','skipped','review')),
  note TEXT,
  started_at INTEGER,
  PRIMARY KEY (batch_id, external_payment_id)
) STRICT;
CREATE INDEX IF NOT EXISTS boleto_mail_items_state ON boleto_mail_items(state,batch_id);
