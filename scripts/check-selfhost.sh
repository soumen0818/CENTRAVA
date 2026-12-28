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
  docker rm --force centrava-check-receiver centrava-check-port > /dev/null 2>&1 || true
  selfhost compose down --volumes --remove-orphans > /dev/null 2>&1 || true
  rm -f infra/compose/selfhost/selfhost.env
  find infra/compose/selfhost/backups -name 'centrava-*.dump' -delete 2> /dev/null || true
  rm -f infra/compose/selfhost/metrics/server.prom
  rm -rf "${work:?}"
}
trap cleanup EXIT

# Stands for whoever gets the alerts: prints what Alertmanager sends.
start_receiver() {
  docker run --detach --rm --name centrava-check-receiver --network centrava-selfhost_outside \
    --network-alias alert-receiver --entrypoint node centrava-api:local --eval '
      require("http").createServer((request, response) => {
        let body = "";
        request.on("data", (chunk) => (body += chunk));
        request.on("end", () => {
          const { status, alerts } = JSON.parse(body);
          for (const { labels, annotations } of alerts)
            console.log(status, labels.alertname, labels.job ?? "", annotations.summary ?? "");
          response.end();
        });
      }).listen(8080)' > /dev/null
}
received() { # WHAT PATTERN SECONDS
  local waited=0
  until docker logs centrava-check-receiver 2>&1 | grep -q "$2"; do
    [ "$waited" -lt "$3" ] || fail "$1: no message in $3 s; got: $(docker logs centrava-check-receiver 2>&1 | tail -n 5)"
    sleep 5
    waited=$((waited + 5))
  done
  echo "ok: $1 (after about $waited s)"
}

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
sed -i "s#^ALERT_WEBHOOK_URL=.*#ALERT_WEBHOOK_URL=http://alert-receiver:8080/#" "$settings"
selfhost up || {
  # On GitHub's arm64 machines port 443 was sometimes taken by the time Caddy started (2026-12-26 and 28).
  echo "who uses ports 80 and 443:"
  sudo -n ss -tuanp 2> /dev/null | grep -E ':(80|443)[[:space:]]' || ss -tuan | grep -E ':(80|443)[[:space:]]' || echo "nobody"
  cat /proc/sys/net/ipv4/ip_local_port_range
  docker ps --all --format '{{.Names}} {{.Status}} {{.Ports}}'
  fail "the installation"
}
start_receiver
selfhost status

step "What can be reached from outside"
open="$(selfhost compose ps --format '{{.Service}} {{.Ports}}' | grep -- '->' | sort)"
expect "only Caddy and Grafana have ports" "caddy grafana" "$(cut -d' ' -f1 <<< "$open" | tr '\n' ' ')"
expect "Grafana only on this machine" "grafana 127.0.0.1:3300->3000/tcp" "$(grep '^grafana' <<< "$open")"
[[ "$(grep '^grafana' <<< "$open")" != *0.0.0.0* ]] || fail "Grafana can be reached from outside"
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

step "Monitoring"
prometheus() { selfhost compose exec -T prometheus wget -qO- "http://127.0.0.1:9090/api/v1/query?query=$1"; }
for _ in $(seq 20); do
  [ "$(prometheus 'count(up==1)' | grep -oE '"[0-9]+"\]' || true)" = '"4"]' ] && break
  sleep 3
done
expect "all four parts are measured" '"4"]' "$(prometheus 'count(up==1)')"
expect "the backup's age is known" "centrava_backup_last_success" "$(prometheus centrava_backup_last_success_timestamp_seconds)"
grafana_password="$(sed -n 's/^GRAFANA_PASSWORD=//p' "$settings")"
expect "Grafana asks for a password" "401" "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3300/api/search)"
expect "the dashboards are there" "centrava-overview" "$(curl -s --user "admin:$grafana_password" http://127.0.0.1:3300/api/search)"
selfhost test-alert
received "a test alert arrives" "firing TestAlert" 60
selfhost compose stop indexer
received "a stopped indexer is reported" "firing ServiceDown indexer" 240
status="$(selfhost status 2>&1 || true)"
expect "status shows it too" "indexer does not answer" "$status"
selfhost compose start indexer
received "and its return" "resolved ServiceDown indexer" 420
! docker logs centrava-check-receiver 2>&1 | grep "firing" | grep -vE "TestAlert|ServiceDown" ||
  fail "alerts that nobody caused"

step "Stop, start again"
selfhost down
docker run --detach --rm --name centrava-check-port --publish 127.0.0.1:443:8080 --entrypoint node centrava-api:local \
  --eval 'require("http").createServer().listen(8080)' > /dev/null
expect "a port that is taken is named" "already uses port 443" "$(selfhost up 2>&1 || true)"
docker rm --force centrava-check-port > /dev/null
selfhost up > "$work/up.log" 2>&1 || { cat "$work/up.log"; fail "the second start"; }
expect "the data is still there" "after-restore" "$(call GET /customers)"
selfhost status

step "Behind Tailscale, without a public address"
sed -i "s/^TUNNEL=.*/TUNNEL=tailscale/" "$settings"
selfhost up > "$work/up.log" 2>&1 || { cat "$work/up.log"; fail "the start behind a tunnel"; }
expect "only this computer can reach it" "127.0.0.1:8880->8080/tcp, 127.0.0.1:8881->8081/tcp" "$(selfhost compose ps --format '{{.Ports}}' caddy)"
[[ "$(selfhost compose ps --format '{{.Ports}}')" != *"0.0.0.0:"* ]] || fail "a port is open to the network"
expect "the API answers on its own port" "401" "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8881/v1/whoami)"
expect "signing in through the tunnel" "$email" "$(curl -s --max-time 30 --header "Origin: $web" --header "Content-Type: application/json" \
  --header "X-Forwarded-For: 203.0.113.7" --header "X-Forwarded-Proto: https" \
  --data "{\"email\":\"$email\",\"password\":\"$password\"}" http://127.0.0.1:8880/api/v1/auth/sign-in/email)"
expect "the visitor's address is known" "203.0.113.7" "$(selfhost compose exec -T postgres psql -U postgres -d centrava -Atc \
  "SELECT ip_address FROM sessions ORDER BY created_at DESC LIMIT 1")"
# Stands for Tailscale: writes down what it is told.
mkdir "$work/bin"
cat > "$work/bin/tailscale" <<FAKE
#!/bin/sh
if [ "\$1" = status ]; then printf '{\n  "Self": {\n    "DNSName": "%s.",\n' "\$FAKE_NAME"; else echo "\$*" >> "$work/tailscale.log"; fi
FAKE
chmod +x "$work/bin/tailscale"
expect "another computer's name is refused" "calls this computer 'other.ts.net'" "$(PATH="$work/bin:$PATH" FAKE_NAME=other.ts.net selfhost share public 2>&1 || true)"
[ ! -e "$work/tailscale.log" ] || fail "something was shared under the wrong name"
expect "private is said" "Only devices signed in" "$(PATH="$work/bin:$PATH" FAKE_NAME=localhost selfhost share private)"
! grep -E '^funnel --bg' "$work/tailscale.log" || fail "'share private' made it public"
expect "private uses serve" "serve --bg --https=8443 http://127.0.0.1:8881" "$(cat "$work/tailscale.log")"
expect "public is said" "Everybody" "$(PATH="$work/bin:$PATH" FAKE_NAME=localhost selfhost share public)"
expect "public uses funnel" "funnel --bg --https=443 http://127.0.0.1:8880" "$(cat "$work/tailscale.log")"

printf '\nself-hosting check passed (%s)\n' "$(uname -m)"
