CREATE TABLE IF NOT EXISTS manual_receivables (
  receivable_id TEXT PRIMARY KEY REFERENCES receivables(id)
) STRICT;
