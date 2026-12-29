CREATE TABLE IF NOT EXISTS fiscal_manual_requests (
  financial_account_id TEXT NOT NULL,
  external_payment_id TEXT NOT NULL,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  competence TEXT NOT NULL,
  service_code TEXT NOT NULL,
  nbs TEXT NOT NULL,
  description TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents>0),
  requested_by INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (financial_account_id,external_payment_id),
  FOREIGN KEY (financial_account_id,external_payment_id)
    REFERENCES fiscal_jobs(financial_account_id,external_payment_id)
) STRICT;
