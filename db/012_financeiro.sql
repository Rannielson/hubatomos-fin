CREATE TABLE IF NOT EXISTS cost_centers (
  id TEXT PRIMARY KEY,
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  name TEXT NOT NULL,
  product_id TEXT REFERENCES products(id),
  UNIQUE (financial_account_id, id),
  UNIQUE (financial_account_id, name),
  UNIQUE (financial_account_id, product_id)
) STRICT;

CREATE TABLE IF NOT EXISTS payables (
  id TEXT PRIMARY KEY,
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  center_id TEXT NOT NULL,
  supplier TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  competence TEXT NOT NULL,
  due_date TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  paid_date TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  FOREIGN KEY (financial_account_id, center_id) REFERENCES cost_centers(financial_account_id, id)
) STRICT;

CREATE INDEX IF NOT EXISTS payables_month ON payables(financial_account_id,due_date);
CREATE INDEX IF NOT EXISTS payables_competence ON payables(financial_account_id,competence);

CREATE TABLE IF NOT EXISTS payable_files (
  id TEXT PRIMARY KEY,
  payable_id TEXT NOT NULL REFERENCES payables(id),
  name TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  content_base64 TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS payable_files_owner ON payable_files(payable_id);

CREATE TABLE IF NOT EXISTS payment_cash_details (
  payment_id TEXT PRIMARY KEY REFERENCES payments(id),
  credited_on TEXT,
  estimated_on TEXT,
  net_cents INTEGER CHECK (net_cents >= 0)
) STRICT;
