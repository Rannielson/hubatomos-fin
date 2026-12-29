CREATE TABLE IF NOT EXISTS customer_financial_situation_changes (
  id INTEGER PRIMARY KEY,
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  situation TEXT NOT NULL CHECK (situation IN ('auto','active','delinquent','suspended','trial','cancelled')),
  cancellation_date TEXT,
  cancellation_reason TEXT,
  changed_by INTEGER NOT NULL REFERENCES users(id),
  changed_at INTEGER NOT NULL,
  CHECK (
    (situation='cancelled' AND cancellation_date IS NOT NULL AND cancellation_reason IS NOT NULL AND length(trim(cancellation_reason))>0)
    OR (situation<>'cancelled' AND cancellation_date IS NULL AND cancellation_reason IS NULL)
  )
) STRICT;

CREATE INDEX IF NOT EXISTS customer_financial_situation_history
ON customer_financial_situation_changes(financial_account_id,customer_id,id DESC);

CREATE VIEW IF NOT EXISTS customer_financial_situations AS
WITH relationships AS (
  SELECT financial_account_id,customer_id FROM customer_asaas_situations
  UNION
  SELECT financial_account_id,customer_id FROM customer_financial_situation_changes
)
SELECT r.financial_account_id,r.customer_id,
  coalesce(nullif(ch.situation,'auto'),asaas.situation,'unlinked') AS situation,
  coalesce(ch.situation,'auto') AS selection,ch.cancellation_date,ch.cancellation_reason
FROM relationships r
LEFT JOIN customer_asaas_situations asaas ON asaas.financial_account_id=r.financial_account_id AND asaas.customer_id=r.customer_id
LEFT JOIN customer_financial_situation_changes ch ON ch.id=(
  SELECT max(h.id) FROM customer_financial_situation_changes h WHERE h.financial_account_id=r.financial_account_id AND h.customer_id=r.customer_id
);
