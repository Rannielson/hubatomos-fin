CREATE TABLE IF NOT EXISTS fiscal_deliveries (
  access_key TEXT PRIMARY KEY REFERENCES fiscal_notes(access_key),
  state TEXT NOT NULL CHECK (state IN ('pending','sending','sent','review')),
  next_at INTEGER NOT NULL,
  detail TEXT,
  recipient TEXT,
  receipt TEXT
) STRICT;
