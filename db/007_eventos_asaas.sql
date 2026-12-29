CREATE TABLE IF NOT EXISTS asaas_webhook_events (
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  external_event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payment_external_id TEXT,
  invoice_external_id TEXT,
  resource_status TEXT,
  source_created_at TEXT,
  received_at INTEGER NOT NULL,
  PRIMARY KEY (financial_account_id, external_event_id)
) STRICT;
