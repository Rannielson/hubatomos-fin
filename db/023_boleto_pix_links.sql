CREATE TABLE IF NOT EXISTS boleto_pix_links (
  token_hash TEXT PRIMARY KEY,
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  external_payment_id TEXT NOT NULL,
  external_payer_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS boleto_pix_links_expiration ON boleto_pix_links (expires_at);
