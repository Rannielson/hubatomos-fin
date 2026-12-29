CREATE TABLE IF NOT EXISTS payable_payment_details (
  payable_id TEXT PRIMARY KEY REFERENCES payables(id),
  payment_account TEXT NOT NULL CHECK (length(payment_account) BETWEEN 1 AND 120),
  observation TEXT CHECK (length(observation) <= 500)
) STRICT;
