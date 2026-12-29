CREATE TABLE IF NOT EXISTS payment_charge_types (
  payment_id TEXT PRIMARY KEY REFERENCES payments(id),
  kind TEXT NOT NULL CHECK (kind IN ('avulsas','assinaturas','parceladas'))
) STRICT;
