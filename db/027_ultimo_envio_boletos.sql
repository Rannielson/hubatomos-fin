CREATE TABLE IF NOT EXISTS boleto_email_last_sent (
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  external_payment_id TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (financial_account_id,external_payment_id)
) STRICT;
