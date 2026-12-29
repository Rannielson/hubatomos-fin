CREATE TABLE IF NOT EXISTS boleto_email_opens (
  token_hash TEXT PRIMARY KEY,
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  external_payment_id TEXT NOT NULL,
  sent_at INTEGER,
  opened_at INTEGER
) STRICT;

CREATE INDEX IF NOT EXISTS boleto_email_opens_by_send
ON boleto_email_opens(financial_account_id, external_payment_id, sent_at);
