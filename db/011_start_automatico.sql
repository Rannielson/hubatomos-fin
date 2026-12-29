CREATE TABLE IF NOT EXISTS activation_start_jobs (
  event_id TEXT PRIMARY KEY REFERENCES activation_events(id),
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  next_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  lease TEXT,
  batch_id TEXT UNIQUE REFERENCES issued_batches(id)
) STRICT;

CREATE INDEX IF NOT EXISTS activation_start_due
  ON activation_start_jobs (financial_account_id, next_at)
  WHERE batch_id IS NULL AND next_at IS NOT NULL;
