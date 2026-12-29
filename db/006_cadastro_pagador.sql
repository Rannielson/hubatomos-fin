CREATE TABLE IF NOT EXISTS closing_payer_registrations (
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  requested_at INTEGER NOT NULL,
  PRIMARY KEY (financial_account_id, customer_id)
) STRICT;
