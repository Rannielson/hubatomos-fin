CREATE TABLE IF NOT EXISTS customer_billing_emails (
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  email TEXT NOT NULL CHECK (length(email) BETWEEN 1 AND 254),
  PRIMARY KEY (financial_account_id,customer_id)
) STRICT;
