CREATE TABLE IF NOT EXISTS product_billing_payers (
  customer_product_id TEXT NOT NULL REFERENCES customer_products(id),
  financial_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  external_payer_id TEXT NOT NULL,
  approved_by INTEGER NOT NULL REFERENCES users(id),
  approved_at INTEGER NOT NULL,
  PRIMARY KEY (customer_product_id, financial_account_id)
) STRICT;
