CREATE TABLE IF NOT EXISTS atomossign_requests (
  signature_id TEXT PRIMARY KEY REFERENCES contract_signatures(id),
  original_base64 TEXT NOT NULL,
  original_sha256 TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  next_seal_at INTEGER NOT NULL DEFAULT 0,
  sealed_sha256 TEXT,
  verification_hash TEXT,
  certificate_sha256 TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS atomossign_parties (
  id TEXT PRIMARY KEY,
  signature_id TEXT NOT NULL REFERENCES atomossign_requests(signature_id),
  role TEXT NOT NULL CHECK (role IN ('Contratante','Contratada')),
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  invited_at INTEGER,
  invite_lease_until INTEGER NOT NULL DEFAULT 0,
  otp_hash TEXT,
  otp_expires_at INTEGER,
  otp_sent_at INTEGER,
  otp_day INTEGER,
  otp_requests INTEGER NOT NULL DEFAULT 0,
  otp_attempts INTEGER NOT NULL DEFAULT 0,
  session_hash TEXT,
  session_expires_at INTEGER,
  accepted_at INTEGER,
  appearance TEXT,
  accepted_consent TEXT,
  UNIQUE (signature_id, role)
) STRICT;
