CREATE TABLE IF NOT EXISTS customer_source_profiles (
  source TEXT NOT NULL,
  source_account TEXT NOT NULL,
  external_id TEXT NOT NULL,
  profile TEXT NOT NULL,
  PRIMARY KEY (source, source_account, external_id),
  FOREIGN KEY (source, source_account, external_id)
    REFERENCES customer_sources(source, source_account, external_id) ON DELETE CASCADE
) STRICT;
