#!/usr/bin/env bash
# Migration check (plan P2-T10), run in CI and safe to run locally.
#
#   1. Fresh:   apply every migration to an empty database; a second run applies nothing; the
#               seed runs twice and the second run changes nothing; the schema files and the
#               migrations agree (drizzle-kit generates nothing new).
#   2. Upgrade: check out BASE_REF (the previous release, or the previous commit), migrate and seed
#               its database, then apply this version's migrations on top. The runner refuses
#               if a migration that BASE_REF already had was edited. The upgraded schema must be
#               identical to the fresh one.
#
# It uses its own compose project, volume, port (55432) and random passwords, so it never touches
# the local development database.
#
# Usage: scripts/check-migrations.sh [BASE_REF]     (no BASE_REF: only the fresh check)
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
base_ref="${1:-}"
port=55432
project="centrava-migration-check"
work="$(mktemp -d)"
env_file="$work/.env"
base_tree="$work/base"

step() { printf '\n==> %s\n' "$*"; }
fail() { printf '\nmigration check FAILED: %s\n' "$*" >&2; exit 1; }

# A throw-away .env: the example with random secrets and our own port.
node -e '
  const fs = require("node:fs"), { randomBytes } = require("node:crypto");
  const values = new Map();
  const text = fs.readFileSync(".env.example", "utf8")
    .replace(/replace-with-[a-z0-9-]+/g, (t) => values.get(t) ?? values.set(t, randomBytes(24).toString("hex")).get(t))
    .replaceAll("@localhost:5432/", "@localhost:" + process.argv[1] + "/")
    .replace(/^POSTGRES_HOST_PORT=.*$/m, "POSTGRES_HOST_PORT=" + process.argv[1]);
  fs.writeFileSync(process.argv[2], text, { mode: 0o600 });
' "$port" "$env_file"
# The database CLIs also read the repository's .env; exported values win (node --env-file never
# overrides), so they reach this check's database, never the development one.
env_value() { grep -E "^$1=" "$env_file" | cut -d= -f2-; }
export DATABASE_URL_MIGRATE DATABASE_URL_APP DATABASE_URL_SYSTEM DATABASE_URL_AUTH NODE_ENV=development
DATABASE_URL_MIGRATE="$(env_value DATABASE_URL_MIGRATE)"
DATABASE_URL_APP="$(env_value DATABASE_URL_APP)"
DATABASE_URL_SYSTEM="$(env_value DATABASE_URL_SYSTEM)"
DATABASE_URL_AUTH="$(env_value DATABASE_URL_AUTH)"

compose() { docker compose --project-name "$project" --env-file "$env_file" -f "$root/infra/compose/docker-compose.yml" "$@"; }

cleanup() {
  compose down --volumes --remove-orphans >/dev/null 2>&1 || true
  if [ -d "$base_tree" ]; then git -C "$root" worktree remove --force "$base_tree" >/dev/null 2>&1 || true; fi
  rm -rf "$work"
}
trap cleanup EXIT

fresh_database() {
  compose down --volumes --remove-orphans >/dev/null 2>&1 || true
  compose up --detach --wait postgres >/dev/null
}

schema_dump() {
  # pg_dump adds a random \restrict key to every dump; it is not part of the schema.
  compose exec -T postgres pg_dump --username postgres --schema-only --no-comments centrava |
    sed -E '/^\\(un)?restrict /d'
}

expect_output() { # expect_output <pattern> <command…>
  local pattern="$1" output
  shift
  output="$("$@" 2>&1)" || { printf '%s\n' "$output" >&2; fail "'$*' exited with an error"; }
  printf '%s\n' "$output" | tail -n 1
  printf '%s\n' "$output" | grep -Eq "$pattern" || fail "'$*' did not print /$pattern/"
}

step "Fresh database: apply every migration"
fresh_database
expect_output 'applied [1-9][0-9]* migration' pnpm db:migrate
expect_output 'applied 0 migration' pnpm db:migrate
expect_output 'seeded' pnpm db:seed
expect_output 'nothing changed' pnpm db:seed
schema_dump >"$work/fresh.sql"

step "Schema files and migrations agree"
journal=packages/db/migrations/meta/_journal.json
cp "$journal" "$work/journal.json"
before="$(ls packages/db/migrations packages/db/migrations/meta)"
(cd packages/db && pnpm --silent generate --name=ci-drift-check >/dev/null)
if [ "$(ls packages/db/migrations packages/db/migrations/meta)" != "$before" ] || ! cmp -s "$journal" "$work/journal.json"; then
  cp "$work/journal.json" "$journal"
  rm -f packages/db/migrations/*_ci-drift-check.sql
  for snapshot in packages/db/migrations/meta/*_snapshot.json; do
    git ls-files --error-unmatch "$snapshot" >/dev/null 2>&1 || rm -f "$snapshot"
  done
  fail "src/schema has changes with no migration: run pnpm db:generate and commit the result"
fi

if [ -z "$base_ref" ]; then
  step "No base given: upgrade check skipped"
  exit 0
fi
base_sha="$(git rev-parse --verify "$base_ref^{commit}")"
if ! git cat-file -e "$base_sha:packages/db/migrations/meta/_journal.json" 2>/dev/null; then
  step "Base $base_sha has no migrations yet: upgrade check skipped"
  exit 0
fi

step "Upgrade: migrate and seed the base version ($base_sha)"
fresh_database
git worktree add --detach "$base_tree" "$base_sha" >/dev/null
(
  cd "$base_tree"
  pnpm install --frozen-lockfile --silent
  pnpm db:migrate
  if grep -q '"db:seed"' package.json; then pnpm db:seed; fi
)

step "Upgrade: apply this version's migrations on top"
pnpm db:migrate || fail "this version's migrations do not apply on top of $base_sha (was an applied migration edited?)"
expect_output 'applied 0 migration' pnpm db:migrate
pnpm db:seed
schema_dump >"$work/upgraded.sql"

step "Upgraded schema equals the fresh schema"
if ! diff -u "$work/fresh.sql" "$work/upgraded.sql"; then
  fail "the upgraded database differs from a fresh one (diff above)"
fi
step "Migration check passed"
