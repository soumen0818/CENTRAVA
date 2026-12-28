#!/usr/bin/env bash
# Runs Centrava on one server with Docker (infra/compose/docker-compose.selfhost.yml). Needs only Docker
# with Compose, git, curl and openssl. Guide: apps/docs/content/docs/self-hosting.mdx
#
#   scripts/selfhost.sh init --domain D --api-domain D [--smtp-url URL] [--email-from TEXT] [--alert-email ADDRESS]
#   scripts/selfhost.sh init --try      on your own computer: https://localhost, emails in the log
#   scripts/selfhost.sh init --tailscale NAME.TAILNET.ts.net    on a computer without a public address
#   scripts/selfhost.sh share HOW       with Tailscale: private (your own devices), public (everybody) or off
#   scripts/selfhost.sh up              builds this version, updates the database, starts everything
#   scripts/selfhost.sh status          is everything healthy, and is the indexer keeping up?
#   scripts/selfhost.sh emails          the last emails of a try-out, which are only logged
#   scripts/selfhost.sh test-alert      sends one alert, to see that it reaches you
#   scripts/selfhost.sh backup          one database backup now (one a day is made anyway)
#   scripts/selfhost.sh restore FILE    replaces the database with a backup
#   scripts/selfhost.sh down            stops everything; data stays
#   scripts/selfhost.sh compose ...     any other docker compose command, e.g. compose logs -f indexer
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
here="$root/infra/compose/selfhost"
env_file="${SELFHOST_ENV_FILE:-$here/selfhost.env}"

fail() { echo "selfhost: $*" >&2; exit 1; }
compose() {
  local files=(--file "$root/infra/compose/docker-compose.selfhost.yml")
  if tunnelled; then files+=(--file "$root/infra/compose/docker-compose.tunnel.yml"); fi
  docker compose "${files[@]}" --env-file "$env_file" "$@"
}
# Tailscale has the public address and the certificate, and Caddy answers on this computer only.
tunnelled() { [ -n "$(setting TUNNEL)" ]; }
setting() { sed -n "s/^$1=//p" "$env_file" | tail -n 1 | sed "s/^'\(.*\)'$/\1/"; }
random() { openssl rand -hex 32; }

init() {
  local domain="" api_domain="" smtp_url="" email_from="" alert_email="" node_env=production try=false tunnel="" api_port=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --domain) domain="${2:?}"; shift 2 ;;
      --api-domain) api_domain="${2:?}"; shift 2 ;;
      --smtp-url) smtp_url="${2:?}"; shift 2 ;;
      --email-from) email_from="${2:?}"; shift 2 ;;
      --alert-email) alert_email="${2:?}"; shift 2 ;;
      --tailscale) tunnel=tailscale domain="${2:?}"; shift 2 ;;
      --try) try=true; shift ;;
      *) fail "unknown option $1" ;;
    esac
  done
  # A second `init` would make new secrets, and the old database would be unreadable with them.
  [ ! -e "$env_file" ] || fail "$env_file exists already. Edit it, then run 'scripts/selfhost.sh up'"
  if [ "$try" = true ]; then
    domain=localhost api_domain=api.localhost node_env=development
  fi
  if [ -n "$tunnel" ]; then
    [ "$try" = false ] || fail "--try needs no tunnel"
    [[ "$domain" == *.ts.net ]] || fail "give this computer's full Tailscale name, such as centrava.tail1234.ts.net ('tailscale status --json' shows it as DNSName)"
    # A computer has one Tailscale name, so the API is on another port of it.
    api_domain="$domain" api_port=:8443
  fi
  local name='^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$'
  [[ "$domain" =~ $name && "$api_domain" =~ $name ]] ||
    fail "give both names, without https://: --domain centrava.example.com --api-domain api.centrava.example.com"
  [ -n "$tunnel" ] || [ "$domain" != "$api_domain" ] || fail "the website and the API need two different names"
  case "$smtp_url$email_from$alert_email" in *"'"*) fail "the email settings cannot contain a single quote (write %27 in the URL)" ;; esac

  mkdir -p "$here/backups" "$here/metrics"
  # Readable by you only; written in one step, never over an existing file.
  (umask 077; set -o noclobber; cat > "$env_file") <<SETTINGS
# Settings and secrets of this server, made by scripts/selfhost.sh init. Never share or commit this file.
# KEEP A COPY somewhere else, apart from the database backups: without WEBHOOK_SECRET_KEK,
# API_KEY_PEPPER_V1 and BETTER_AUTH_SECRET, a restored database cannot be used fully.
# After a change: scripts/selfhost.sh up

# ------------------------------------------------------------ addresses
APP_DOMAIN=$domain
API_DOMAIN=$api_domain
APP_URL=https://$domain
API_URL=https://$api_domain$api_port
# "tailscale": the public address belongs to Tailscale, and this computer opens no ports. See: scripts/selfhost.sh share
TUNNEL=$tunnel

# ------------------------------------------------------------ email
# smtps://USER:PASSWORD@smtp.example.com:465 (write special characters in the password as %XX)
SMTP_URL='$smtp_url'
EMAIL_FROM='${email_from:-Centrava (testnet) <no-reply@$domain>}'
# "development" prints emails in the log instead of sending them. For a try-out only.
API_NODE_ENV=$node_env

# ------------------------------------------------------------ monitoring
# Dashboards and alerts. Empty: none (saves about 400 MB of memory).
COMPOSE_PROFILES=monitoring
# Who gets the alerts, through SMTP_URL. Try it: scripts/selfhost.sh test-alert
ALERT_EMAIL_TO='$alert_email'
# Also possible: an address that receives alerts as JSON (Alertmanager's webhook format).
ALERT_WEBHOOK_URL=
# If the whole server is down, it cannot send an alert. An address of a "dead man's switch" service, such as
# healthchecks.io, is called every 5 minutes; when the calls stop, that service tells you.
ALERT_HEARTBEAT_URL=
# For Grafana (user: admin). Read when Grafana starts for the first time.
GRAFANA_PASSWORD=$(openssl rand -hex 16)

# ------------------------------------------------------------ Stellar
STELLAR_NETWORK=testnet
# Comma-separated: the first is used while it answers.
STELLAR_RPC_URLS=https://soroban-testnet.stellar.org

# ------------------------------------------------------------ database
# About a quarter of the server's memory, at most.
POSTGRES_SHARED_BUFFERS=256MB
BACKUP_KEEP=14
BACKUP_USER=$(id -u):$(id -g)

# ------------------------------------------------------------ secrets
# The database passwords are set when the database is created: changing one here is not enough.
POSTGRES_PASSWORD=$(random)
DB_OWNER_PASSWORD=$(random)
DB_APP_PASSWORD=$(random)
DB_SYSTEM_PASSWORD=$(random)
DB_AUTH_PASSWORD=$(random)
BETTER_AUTH_SECRET=$(random)
API_KEY_PEPPER_V1=$(random)
WEBHOOK_SECRET_KEK=$(random)
SETTINGS
  echo "Wrote $env_file"
  [ -n "$smtp_url" ] || [ "$node_env" = development ] || echo "Next: set SMTP_URL in it (sign-up sends an email)."
  echo "Then: scripts/selfhost.sh up"
}

up() {
  mkdir -p "$here/backups" "$here/metrics"
  if [ -z "$(setting SMTP_URL)" ] && [ "$(setting API_NODE_ENV)" != development ]; then
    fail "SMTP_URL in $env_file is empty: nobody could sign up without the verification email"
  fi
  ports_free
  # One image after the other: several at once need more memory than a small server has.
  COMPOSE_PARALLEL_LIMIT=1 compose build
  compose up --detach --remove-orphans
  wait_healthy
  if tunnelled; then
    answers_here || { compose logs --tail 15 caddy >&2; fail "everything runs, but Caddy does not answer; its log is above"; }
    echo "Centrava is running on this computer. Who can open $(setting APP_URL)?"
    echo "Decide with: scripts/selfhost.sh share private | public | off"
    return
  fi
  # The first start on a server waits here for its certificates.
  local attempt
  for attempt in $(seq 30); do
    if reachable "$(setting APP_URL)" && reachable "$(setting API_URL)"; then
      echo "Centrava is running: $(setting APP_URL)"
      return
    fi
    sleep 3
  done
  compose logs --tail 15 caddy >&2
  fail "everything runs, but $(setting APP_URL) or $(setting API_URL) does not answer. Do both names lead to this server, and are ports 80 and 443 open? Caddy's log is above"
}

# Said before the long build, and in plain words: Docker's own message comes at the very end of it.
ports_free() {
  local port http="${HTTP_PORT:-$(setting HTTP_PORT)}" https="${HTTPS_PORT:-$(setting HTTPS_PORT)}"
  [ -z "$(compose ps --quiet caddy)" ] || return 0 # ours has them already
  if tunnelled; then http="$(app_port)" https="$(api_port)"; fi
  for port in "${http:-80}" "${https:-443}"; do
    if (exec 3<> "/dev/tcp/127.0.0.1/$port") 2> /dev/null; then
      fail "another program on this server already uses port $port (perhaps nginx or apache2). 'sudo ss -ltnp' names it; stop it, then run this again"
    fi
  done
}

app_port() { local port; port="$(setting TUNNEL_APP_PORT)"; echo "${port:-8880}"; }
api_port() { local port; port="$(setting TUNNEL_API_PORT)"; echo "${port:-8881}"; }
answers_here() { reachable "http://127.0.0.1:$(app_port)" && reachable "http://127.0.0.1:$(api_port)"; }

# Tailscale keeps these two rules after a restart of the computer.
share() {
  tunnelled || fail "this Centrava has its own address: 'share' is for one made with 'init --tailscale'"
  command -v tailscale > /dev/null || fail "Tailscale is not installed: https://tailscale.com/download"
  local how="${1:-}" verb
  case "$how" in private) verb=serve ;; public) verb=funnel ;; off) ;; *) fail "share private, share public or share off" ;; esac
  if [ "$how" != off ]; then
    answers_here || fail "Centrava does not run: 'scripts/selfhost.sh up' first"
    local own
    own="$(tailscale status --json | sed -n 's/^    "DNSName": "\(.*\)\.",$/\1/p' | head -n 1)"
    [ "$own" = "$(setting APP_DOMAIN)" ] || fail "Tailscale calls this computer '$own', but Centrava was set up for '$(setting APP_DOMAIN)'"
  fi
  # From public to private, too: a port has one rule, so the old ones go first.
  tailscale funnel --https=443 off > /dev/null 2>&1 || true
  tailscale funnel --https=8443 off > /dev/null 2>&1 || true
  tailscale serve --https=443 off > /dev/null 2>&1 || true
  tailscale serve --https=8443 off > /dev/null 2>&1 || true
  if [ "$how" = off ]; then echo "Nobody can open Centrava now. It still runs on this computer."; return; fi
  tailscale "$verb" --bg --https=443 "http://127.0.0.1:$(app_port)"
  tailscale "$verb" --bg --https=8443 "http://127.0.0.1:$(api_port)"
  case "$how" in
    private) echo "Only devices signed in to your Tailscale account can open $(setting APP_URL)" ;;
    public) echo "Everybody on the internet can open $(setting APP_URL)" ;;
  esac
}

services=(postgres api indexer worker docs web caddy)
monitored() { case ",$(setting COMPOSE_PROFILES)," in *,monitoring,*) return 0 ;; *) return 1 ;; esac; }

# From outside, with a valid certificate. A try-out on localhost has one that only Caddy knows.
reachable() {
  local options=(--silent --fail --max-time 10 --output /dev/null)
  case "$1" in https://localhost | https://*.localhost) options+=(--insecure) ;; esac
  curl "${options[@]}" "$1/healthz"
}

wait_healthy() {
  local waited=0 service state
  if monitored; then services+=(prometheus alertmanager grafana); fi
  for service in "${services[@]}"; do
    while :; do
      state="$(compose ps --all --format '{{.State}} {{.Health}}' "$service")"
      case "$state" in "running healthy" | "running ") break ;; esac
      if [ "$waited" -ge 180 ]; then
        compose logs --tail 30 "$service" >&2
        fail "$service is not healthy after 3 minutes ($state); its last log lines are above"
      fi
      sleep 2
      waited=$((waited + 2))
    done
  done
}

status() {
  compose ps --all --format 'table {{.Service}}\t{{.Status}}'
  local service port
  for service in api:4000 indexer:4100 worker:4200; do
    port="${service#*:}"
    printf '%-8s ' "${service%%:*}"
    compose exec -T "${service%%:*}" node -e \
      "fetch('http://127.0.0.1:$port/readyz').then(async r=>{console.log(r.ok?'ready':'NOT READY',await r.text());process.exit(r.ok?0:1)},e=>{console.log('NOT READY',e.message);process.exit(1)})" ||
      { failed=true; echo "         (see: scripts/selfhost.sh compose logs ${service%%:*})"; }
  done
  if monitored; then
    if [ -z "$(setting ALERT_EMAIL_TO)$(setting ALERT_WEBHOOK_URL)" ]; then echo "alerts go to nobody: set ALERT_EMAIL_TO"; fi
    echo "alerts now:"
    compose exec -T alertmanager amtool --alertmanager.url=http://127.0.0.1:9093 alert query 'severity!="heartbeat"' ||
      failed=true
  fi
  if tunnelled; then
    if answers_here; then echo "answers on this computer"; else echo "DOES NOT ANSWER on this computer"; failed=true; fi
    echo "shared through Tailscale:"
    tailscale funnel status || true
    [ "${failed:-false}" = false ]
    return
  fi
  local url
  for url in "$(setting APP_URL)" "$(setting API_URL)"; do
    if reachable "$url"; then echo "$url answers"; else echo "$url DOES NOT ANSWER"; failed=true; fi
  done
  [ "${failed:-false}" = false ]
}

test_alert() {
  monitored || fail "monitoring is off (COMPOSE_PROFILES in $env_file)"
  [ -n "$(setting ALERT_EMAIL_TO)$(setting ALERT_WEBHOOK_URL)" ] || fail "set ALERT_EMAIL_TO in $env_file, then run 'scripts/selfhost.sh up'"
  # Ends by itself after a minute, which sends a second message ("Resolved").
  compose exec -T alertmanager amtool --alertmanager.url=http://127.0.0.1:9093 alert add TestAlert severity=page \
    --annotation="summary=\"This is a test: alerts from $(setting APP_DOMAIN) reach you\"" \
    --end="$(date -u -d '+1 minute' +%Y-%m-%dT%H:%M:%SZ)"
  echo "Sent. It should arrive within a minute. If it does not: scripts/selfhost.sh compose logs alertmanager"
}

restore() {
  local file answer
  file="$(basename "${1:?which file? See infra/compose/selfhost/backups}")"
  [ -f "$here/backups/$file" ] || fail "$file is not in $here/backups"
  if [ "${2:-}" != --yes ]; then
    echo "This replaces the whole database with $file. Everything newer is lost, except what is on the network."
    read -r -p "Type 'restore' to go on: " answer
    [ "$answer" = restore ] || fail "nothing was changed"
  fi
  compose stop api indexer worker
  # What is there now, in case this was the wrong file.
  compose exec -T backup sh /backup.sh extra
  compose exec -T backup sh /backup.sh restore "$file"
  # An older backup may need this version's migrations: `up` runs them before the services start.
  compose up --detach
  wait_healthy
  echo "Restored. The indexer now reads the ledgers since that backup again."
}

command="${1:-help}"
[ $# -eq 0 ] || shift
case "$command" in
  up | share | status | emails | test-alert | backup | restore | down | compose)
    [ -f "$env_file" ] || fail "no settings yet: run 'scripts/selfhost.sh init' first"
    ;;
esac
case "$command" in
  init) init "$@" ;;
  up) up ;;
  share) share "$@" ;;
  status) status ;;
  emails) compose logs --no-log-prefix api | grep -A 8 "email not sent" | tail -n 40 ;;
  test-alert) test_alert ;;
  backup) compose exec -T backup sh /backup.sh once ;;
  restore) restore "$@" ;;
  down) compose down ;;
  compose) compose "$@" ;;
  *) sed -n '2,18s/^# \{0,1\}//p' "$0"; [ "$command" = help ] ;;
esac
