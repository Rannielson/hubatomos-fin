CREATE TABLE IF NOT EXISTS payment_collection_dates (
  payment_id TEXT PRIMARY KEY REFERENCES payments(id) ON DELETE CASCADE,
  original_due_date TEXT,
  client_paid_date TEXT
) STRICT;
