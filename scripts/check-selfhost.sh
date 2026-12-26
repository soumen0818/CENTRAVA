#!/usr/bin/env bash
# Installs Centrava as the self-hosting guide says, uses it, and proves that a backup brings everything
# back (plan P10-T06). nightly.yml runs it on clean amd64 and arm64 machines; it is safe to run locally
# when no self-hosted Centrava is set up. It needs ports 80 and 443 and the public Stellar testnet.
#
#   scripts/check-selfhost.sh          removes everything afterwards
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

settings=infra/compose/selfhost/selfhost.env
work="$(mktemp -d)"
web=https://localhost
email="check-$(date +%s)@example.test"
password="only for this check 7431"

step() { printf '\n==> %s\n' "$*"; }
fail() { printf '\nself-hosting check FAILED: %s\n' "$*" >&2; exit 1; }
selfhost() { scripts/selfhost.sh "$@"; }

if [ -e "$settings" ] || [ -n "$(docker volume ls --quiet --filter name=^centrava-selfhost_)" ]; then
  fail "a self-hosted Centrava is already set up here; this check would delete it"
fi

cleanup() {
  selfhost compose down --volumes --remove-orphans > /dev/null 2>&1 || true
  rm -f infra/compose/selfhost/selfhost.env
  find infra/compose/selfhost/backups -name 'centrava-*.dump' -delete 2> /dev/null || true
  rm -rf "${work:?}"
}
trap cleanup EXIT

# The dashboard's requests: session cookie, origin, environment.
call() { # METHOD PATH [curl options]
  local method="$1" path="$2"
  shift 2
  curl --silent --show-error --insecure --max-time 30 --request "$method" \
    --cookie "$work/cookies" --cookie-jar "$work/cookies" \
    --header "Origin: $web" --header "Centrava-Environment: testnet" --header "Content-Type: application/json" \
    "$web/api/v1$path" "$@"
}
expect() { # WHAT WANTED ACTUAL
  [[ "$3" == *"$2"* ]] || fail "$1: expected \"$2\", got: ${3:0:400}"
  echo "ok: $1"
}

step "Refuses to start without settings, and without a way to send email"
expect "no settings" "run 'scripts/selfhost.sh init' first" "$(selfhost up 2>&1 || true)"
selfhost init --domain one.example.com --api-domain two.example.com > /dev/null
expect "no mail server" "SMTP_URL" "$(selfhost up 2>&1 || true)"
expect "a second init" "exists already" "$(selfhost init --try 2>&1 || true)"
expect "the secrets are private" "600" "$(stat -c %a "$settings")"
[ -z "$(git status --porcelain -- "$settings")" ] || fail "git would commit the secrets"
rm -f infra/compose/selfhost/selfhost.env

step "Install"
selfhost init --try
selfhost up
selfhost status

step "What can be reached from outside"
expect "only Caddy has ports" "caddy" "$(selfhost compose ps --format '{{.Service}} {{.Ports}}' | grep -- '->' | cut -d' ' -f1 | sort -u | tr '\n' ' ')"
[ "$(selfhost compose ps --format '{{.Service}} {{.Ports}}' | grep -c -- '->')" = 1 ] || fail "more than Caddy has ports"
expect "the website goes to https" "308 https://localhost/" "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' http://localhost/)"
expect "the API refuses http" "403" "$(curl -s -o /dev/null -w '%{http_code}' http://api.localhost/v1/whoami)"
expect "the API answers on its own name" "unauthenticated" "$(curl -sk https://api.localhost/v1/whoami)"
expect "the documentation" "200" "$(curl -sk -o /dev/null -w '%{http_code}' $web/docs/self-hosting)"
headers="$(curl -skI $web/docs)"
expect "a content policy" "content-security-policy" "$headers"
[[ "$headers" != *middleware* ]] || fail "names of containers leak"

step "What the containers may do"
for service in api indexer worker web docs; do
  expect "$service does not run as root" "node" "$(selfhost compose exec -T "$service" id -un)"
  ! selfhost compose exec -T "$service" touch package.json 2> /dev/null || fail "$service can change its own files"
done
! selfhost compose exec -T postgres timeout 5 bash -c 'echo > /dev/tcp/1.1.1.1/443' 2> /dev/null ||
  fail "the database can reach the internet"
echo "ok: the database cannot reach the internet"

step "Sign up, by the link in the logged email"
version="$(grep -rhoE 'LEGAL_VERSION = "[^"]+"' packages/schemas/src | cut -d'"' -f2)"
expect "an account" "$email" "$(call POST /auth/sign-up/email --data "{\"email\":\"$email\",\"password\":\"$password\",\"name\":\"Check\",\"acceptedTermsVersion\":\"$version\"}")"
link=""
for _ in $(seq 20); do
  link="$(selfhost emails | grep -oE 'https://api\.localhost/v1/auth/verify-email[^ ]+' | tail -n 1 || true)"
  [ -n "$link" ] && break
  sleep 0.5
done
expect "the link verifies" "302" "$(curl -sk -o /dev/null -w '%{http_code}' "$link")"
sign_in() { call POST /auth/sign-in/email --data "{\"email\":\"$email\",\"password\":\"$password\"}"; }
expect "signing in" "$email" "$(sign_in)"
expect "the session cookie is for https only" "__Secure-centrava" "$(cat "$work/cookies")"
expect "an organization" "check-org" "$(call POST /auth/organization/create --data '{"name":"Check","slug":"check-org"}')"
expect "the network's assets are there" "USDC" "$(call GET /assets)"
expect "a customer" "before-backup" "$(call POST /customers --data '{"external_ref":"before-backup"}')"

step "Back up, lose data, restore"
# Everything but the rows. pg_dump writes a random \restrict token into each dump, and PostgreSQL drops
# brackets that change nothing (`(a AND b) AND c`) when it reads a rule again.
structure() {
  selfhost compose exec -T postgres pg_dump -U postgres --schema-only --create centrava | grep -vE '^\\(un)?restrict ' | tr -d '()'
}
structure > "$work/before.sql"
selfhost backup
# Two at the same moment make two files, and a third one with room for two removes the oldest.
selfhost compose exec -T backup sh -c 'sh /backup.sh extra & sh /backup.sh extra & wait'
expect "backups never replace each other" "4" "$(find infra/compose/selfhost/backups -name 'centrava-*.dump' | wc -l)"
# A dump that fails must not leave a file that looks like a backup, nor remove a good one.
! selfhost compose exec -T --env PGPASSWORD=wrong --env BACKUP_KEEP=1 backup sh /backup.sh once 2> /dev/null ||
  fail "a failed backup is reported as a success"
expect "a failed backup changes nothing" "4" "$(find infra/compose/selfhost/backups -name 'centrava-*.dump' | wc -l)"
selfhost compose exec -T --env BACKUP_KEEP=2 backup sh /backup.sh once
expect "only the newest are kept" "2" "$(find infra/compose/selfhost/backups -name 'centrava-*.dump' | wc -l)"
backup="$(find infra/compose/selfhost/backups -name 'centrava-*.dump' | sort | tail -n 1)"
expect "backups are private" "600" "$(stat -c %a "$backup")"
expect "a later customer" "after-backup" "$(call POST /customers --data '{"external_ref":"after-backup"}')"
selfhost restore "$(basename "$backup")" --yes
customers="$(call GET /customers)"
expect "the customer of the backup is back, and the session works" "before-backup" "$customers"
[[ "$customers" != *after-backup* ]] || fail "the restored database has newer data"
expect "writing works" "after-restore" "$(call POST /customers --data '{"external_ref":"after-restore"}')"
structure > "$work/after.sql"
diff "$work/before.sql" "$work/after.sql" || fail "the restored database has other tables, owners, rights or rules"
echo "ok: tables, owners, rights and protection rules are exactly as before ($(grep -c '^GRANT' "$work/after.sql") grants)"

step "Stop, start again"
selfhost down
selfhost up > "$work/up.log" 2>&1 || { cat "$work/up.log"; fail "the second start"; }
expect "the data is still there" "after-restore" "$(call GET /customers)"
selfhost status

printf '\nself-hosting check passed (%s)\n' "$(uname -m)"
