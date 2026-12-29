CREATE TABLE IF NOT EXISTS payment_provider_observations (
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  external_payment_id TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  PRIMARY KEY (financial_account_id,external_payment_id)
) STRICT;

DROP VIEW IF EXISTS customer_effective_situations;
CREATE VIEW IF NOT EXISTS customer_effective_situations AS
WITH calendar AS (
  SELECT date('now','-3 hours') AS day
), owned_charges AS (
  SELECT r.customer_id,b.due_date,b.status
  FROM payments b JOIN payment_items i ON i.payment_id=b.id AND i.released_at IS NULL
  JOIN receivables r ON r.id=i.receivable_id JOIN customer_products cp ON cp.id=r.customer_product_id
  WHERE cp.status='active'
  UNION ALL
  SELECT b.customer_id,b.due_date,b.status
  FROM payments b JOIN customer_sources source
    ON source.source='asaas' AND source.source_account=b.financial_account_id
       AND source.external_id=b.external_payer_id AND source.customer_id=b.customer_id
  WHERE b.external_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM payment_items i WHERE i.payment_id=b.id)
    AND NOT EXISTS (SELECT 1 FROM payment_reviews pr WHERE pr.payment_id=b.id)
), overdue AS (
  SELECT customer_id,min(due_date) AS oldest FROM owned_charges CROSS JOIN calendar
  WHERE status IN ('PENDING','OVERDUE') AND due_date<calendar.day
  GROUP BY customer_id
), products_status AS (
  SELECT customer_id, max(CASE WHEN status='active' THEN 1 ELSE 0 END) AS has_active, max(CASE WHEN status='suspended' THEN 1 ELSE 0 END) AS has_suspended,
    max(CASE WHEN status='trial' THEN 1 ELSE 0 END) AS has_trial, max(CASE WHEN status='cancelled' THEN 1 ELSE 0 END) AS has_cancelled
  FROM customer_products GROUP BY customer_id
), ranked AS (
  SELECT c.id AS customer_id,coalesce(ps.has_active,0) AS has_active,ch.cancellation_date,ch.cancellation_reason,
    CASE
      WHEN ch.situation IN ('suspended','trial','cancelled') THEN ch.situation
      WHEN ps.has_active=1 AND date(od.oldest,'+16 days')<=calendar.day THEN 'suspended'
      WHEN ch.situation='delinquent' THEN 'delinquent'
      WHEN ps.has_active=1 AND (od.oldest IS NOT NULL OR EXISTS (
        SELECT 1 FROM customer_sources cs WHERE cs.customer_id=c.id AND cs.source='atomos_chat'
          AND cs.source_status='active' AND cs.billing_status='delinquent'
          AND NOT EXISTS (
            SELECT 1 FROM owned_charges b WHERE b.customer_id=c.id
              AND b.status IN ('PENDING','OVERDUE','CONFIRMED','RECEIVED','RECEIVED_IN_CASH','DUNNING_RECEIVED')
          )
      )) THEN 'delinquent'
      WHEN ps.has_active=1 THEN 'active'
      WHEN ps.has_suspended=1 THEN 'suspended'
      WHEN ps.has_trial=1 THEN 'trial'
      WHEN ps.has_cancelled=1 THEN 'cancelled'
      ELSE 'trial'
    END AS situation
  FROM customers c LEFT JOIN products_status ps ON ps.customer_id=c.id
  LEFT JOIN customer_situation_changes ch ON ch.id=(
    SELECT max(history.id) FROM customer_situation_changes history WHERE history.customer_id=c.id
  )
  LEFT JOIN overdue od ON od.customer_id=c.id CROSS JOIN calendar
)
SELECT *, CASE WHEN has_active=1 AND situation IN ('active','delinquent') THEN 1 ELSE 0 END AS allows_billing FROM ranked;
