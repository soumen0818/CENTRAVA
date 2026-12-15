#!/usr/bin/env bash
# Runs once, when the local Postgres volume is first created (docker-entrypoint-initdb.d).
# Creates the three login roles and the `centrava` database for LOCAL DEVELOPMENT only.
# Production roles are created by the platform/IaC, never by this script.
#
# Role names and passwords are read from the same DATABASE_URL_* values the services use,
# so .env stays the single source of truth. Passwords must be URL-safe (pnpm env:init
# generates hex). Table privileges are granted by migrations (P2), not here.
set -euo pipefail

user_of() { local rest="${1#*://}"; echo "${rest%%:*}"; }
pass_of() { local rest="${1#*://}"; rest="${rest#*:}"; echo "${rest%%@*}"; }

for var in DATABASE_URL_MIGRATE DATABASE_URL_APP DATABASE_URL_SYSTEM; do
  if [ -z "${!var:-}" ]; then
    echo "create-roles: $var is not set (run 'pnpm env:init')" >&2
    exit 1
  fi
done

# psql variables (:'name') are quoted by psql itself, so values cannot inject SQL.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v owner_user="$(user_of "$DATABASE_URL_MIGRATE")" -v owner_pass="$(pass_of "$DATABASE_URL_MIGRATE")" \
  -v app_user="$(user_of "$DATABASE_URL_APP")" -v app_pass="$(pass_of "$DATABASE_URL_APP")" \
  -v system_user="$(user_of "$DATABASE_URL_SYSTEM")" -v system_pass="$(pass_of "$DATABASE_URL_SYSTEM")" <<'SQL'
-- Owns the schema; used only to run migrations.
CREATE ROLE :"owner_user" LOGIN PASSWORD :'owner_pass';
-- API: every query is subject to row-level security (tenant isolation).
CREATE ROLE :"app_user" LOGIN NOINHERIT PASSWORD :'app_pass';
-- Indexer and worker: process chain data for all tenants, so they bypass RLS.
CREATE ROLE :"system_user" LOGIN NOINHERIT BYPASSRLS PASSWORD :'system_pass';

CREATE DATABASE centrava OWNER :"owner_user";
REVOKE ALL ON DATABASE centrava FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE centrava TO :"app_user", :"system_user";
SQL

echo "create-roles: created roles and database 'centrava'"
