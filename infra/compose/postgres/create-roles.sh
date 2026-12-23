#!/usr/bin/env bash
# Runs once, when the local Postgres volume is first created (docker-entrypoint-initdb.d).
# Creates Centrava's database roles and the `centrava` database for LOCAL DEVELOPMENT and tests.
# Production roles are created by the platform/IaC with the same names and attributes
# (packages/db/README.md, "Database roles").
#
# Role names are fixed because migrations grant privileges to them by name. Passwords are read
# from the DATABASE_URL_* values the services use, so .env stays the single source of truth.
# Passwords must be URL-safe (pnpm env:init generates hex). Table privileges come from migrations.
set -euo pipefail

user_of() { local rest="${1#*://}"; echo "${rest%%:*}"; }
pass_of() { local rest="${1#*://}"; rest="${rest#*:}"; echo "${rest%%@*}"; }

expect_user() { # <variable> <required role name>
  local url="${!1:-}"
  if [ -z "$url" ]; then
    echo "create-roles: $1 is not set (run 'pnpm env:init')" >&2
    exit 1
  fi
  if [ "$(user_of "$url")" != "$2" ]; then
    echo "create-roles: $1 must connect as '$2' (migrations grant privileges to that role name)" >&2
    exit 1
  fi
}

expect_user DATABASE_URL_MIGRATE centrava_owner
expect_user DATABASE_URL_APP centrava_app
expect_user DATABASE_URL_SYSTEM centrava_system
expect_user DATABASE_URL_AUTH centrava_auth

# psql variables (:'name') are quoted by psql itself, so values cannot inject SQL.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v owner_pass="$(pass_of "$DATABASE_URL_MIGRATE")" \
  -v app_pass="$(pass_of "$DATABASE_URL_APP")" \
  -v system_pass="$(pass_of "$DATABASE_URL_SYSTEM")" \
  -v auth_pass="$(pass_of "$DATABASE_URL_AUTH")" <<'SQL'
-- Owns the database and every schema object; used only to run migrations. Not a superuser.
CREATE ROLE centrava_owner LOGIN PASSWORD :'owner_pass';
-- API: every query on tenant tables is subject to row-level security.
CREATE ROLE centrava_app LOGIN NOINHERIT PASSWORD :'app_pass';
-- Indexer and worker: process chain data for all tenants, so they bypass row-level security.
CREATE ROLE centrava_system LOGIN NOINHERIT BYPASSRLS PASSWORD :'system_pass';
-- Better Auth inside the API: sign-up, sign-in and organizations happen before a tenant is known,
-- so it bypasses row-level security; migrations grant it the identity tables only (0016).
CREATE ROLE centrava_auth LOGIN NOINHERIT BYPASSRLS PASSWORD :'auth_pass';
-- Read-only access for analytics and support; a group role that people's own logins join.
CREATE ROLE centrava_readonly NOLOGIN;

CREATE DATABASE centrava OWNER centrava_owner;
REVOKE ALL ON DATABASE centrava FROM PUBLIC;
GRANT CONNECT ON DATABASE centrava TO centrava_app, centrava_system, centrava_auth, centrava_readonly;
SQL

echo "create-roles: created roles centrava_owner, centrava_app, centrava_system, centrava_auth, centrava_readonly and database 'centrava'"
