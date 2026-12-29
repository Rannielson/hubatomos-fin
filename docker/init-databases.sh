#!/bin/sh
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "${POSTGRES_DB:-$POSTGRES_USER}" \
  --set=hub_secret="$ATOMOSHUB_DB_PASSWORD" --set=seal_secret="$DOCUSEAL_DB_PASSWORD" <<'SQL'
CREATE ROLE atomoshub LOGIN PASSWORD :'hub_secret';
CREATE DATABASE atomoshub OWNER atomoshub;
CREATE ROLE docuseal LOGIN PASSWORD :'seal_secret';
CREATE DATABASE docuseal OWNER docuseal;
REVOKE CONNECT ON DATABASE atomoshub FROM PUBLIC;
REVOKE CONNECT ON DATABASE docuseal FROM PUBLIC;
SQL
