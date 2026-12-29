CREATE TABLE IF NOT EXISTS contract_signatures (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES contracts(id),
  template_id INTEGER NOT NULL,
  template_name TEXT NOT NULL,
  submission_id INTEGER UNIQUE,
  signer_name TEXT NOT NULL,
  signer_email TEXT NOT NULL,
  signing_url TEXT,
  status TEXT NOT NULL CHECK (status IN ('creating','pending','reconciling','completed','declined','expired','failed')),
  email_requested INTEGER NOT NULL CHECK (email_requested IN (0,1)),
  requested_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at TEXT
) STRICT;

CREATE INDEX IF NOT EXISTS contract_signature_history ON contract_signatures(contract_id,created_at DESC);
CREATE INDEX IF NOT EXISTS contract_signature_sync ON contract_signatures(status,updated_at);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_contract_signature ON contract_signatures(contract_id)
  WHERE status IN ('creating','pending','reconciling','completed');

CREATE TABLE IF NOT EXISTS contract_signed_documents (
  signature_id TEXT NOT NULL REFERENCES contract_signatures(id),
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  pdf_base64 TEXT NOT NULL,
  PRIMARY KEY (signature_id,position)
) STRICT;

CREATE TABLE IF NOT EXISTS contract_signature_companies (
  signature_id TEXT PRIMARY KEY REFERENCES contract_signatures(id),
  signer_name TEXT NOT NULL,
  signer_email TEXT NOT NULL,
  signing_url TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS chat_contract_profiles (
  customer_product_id TEXT PRIMARY KEY REFERENCES customer_products(id),
  legal_name TEXT,
  address TEXT,
  cep TEXT,
  agents TEXT,
  channels TEXT,
  term_months INTEGER,
  signer_name TEXT,
  signer_email TEXT
) STRICT;
