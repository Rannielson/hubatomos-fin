CREATE VIEW IF NOT EXISTS customer_asaas_situations AS
WITH charges AS (
  SELECT b.financial_account_id,r.customer_id,b.status,b.due_date
  FROM payments b
  JOIN payment_items i ON i.payment_id=b.id AND i.released_at IS NULL
  JOIN receivables r ON r.id=i.receivable_id
  WHERE b.external_id IS NOT NULL
  UNION ALL
  SELECT b.financial_account_id,b.customer_id,b.status,b.due_date
  FROM payments b
  JOIN customer_sources s ON s.source='asaas' AND s.source_account=b.financial_account_id
    AND s.external_id=b.external_payer_id AND s.customer_id=b.customer_id
  WHERE b.external_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM payment_items i WHERE i.payment_id=b.id)
    AND NOT EXISTS (SELECT 1 FROM payment_reviews pr WHERE pr.payment_id=b.id)
), relationships AS (
  SELECT source_account AS financial_account_id,customer_id
  FROM customer_sources
  WHERE source='asaas' AND source_status='active' AND customer_id IS NOT NULL
  UNION ALL
  SELECT financial_account_id,customer_id FROM billing_payers
  UNION ALL
  SELECT bp.financial_account_id,cp.customer_id
  FROM product_billing_payers bp JOIN customer_products cp ON cp.id=bp.customer_product_id
  UNION ALL
  SELECT financial_account_id,customer_id FROM charges WHERE status<>'DELETED'
), overdue AS (
  SELECT financial_account_id,customer_id,min(due_date) AS oldest_due_date
  FROM charges
  WHERE status IN ('PENDING','OVERDUE') AND due_date<date('now','-3 hours')
  GROUP BY financial_account_id,customer_id
)
SELECT rel.financial_account_id,rel.customer_id,
  CASE WHEN overdue.oldest_due_date IS NULL THEN 'active' ELSE 'delinquent' END AS situation,
  overdue.oldest_due_date
FROM (SELECT DISTINCT financial_account_id,customer_id FROM relationships) rel
LEFT JOIN overdue ON overdue.financial_account_id=rel.financial_account_id AND overdue.customer_id=rel.customer_id;
