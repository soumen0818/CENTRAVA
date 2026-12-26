#!/bin/sh
# Starts Alertmanager with the settings of selfhost.env. Its configuration file cannot read environment
# variables, so this writes it, in memory only (/tmp is a tmpfs), because it holds the mail password.
#   ALERT_EMAIL_TO       who gets the alerts, through SMTP_URL and from EMAIL_FROM
#   ALERT_WEBHOOK_URL    an address that gets them as JSON instead or as well (a chat bridge, a pager)
#   ALERT_HEARTBEAT_URL  called every 5 minutes while alerting works (a "dead man's switch" service)
set -eu
umask 077
config=/tmp/alertmanager.yml

quoted() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/''/g")"; } # a YAML string
decoded() { printf '%b' "$(printf '%s' "$1" | sed 's/\\/\\\\/g; s/%\([0-9A-Fa-f][0-9A-Fa-f]\)/\\x\1/g')"; }
part() { printf '%s' "${SMTP_URL:-}" | sed -nE "s#^smtps?://(([^:@/]*)(:([^@/]*))?@)?([^:/@?]+)(:([0-9]+))?.*#\\$1#p"; }

email=""
if [ -n "${ALERT_EMAIL_TO:-}" ]; then
  host="$(part 5)"
  [ -n "$host" ] || { echo "alertmanager: ALERT_EMAIL_TO needs SMTP_URL, such as smtps://user:password@host:465" >&2; exit 1; }
  case "$SMTP_URL" in smtps:*) port=465 ;; *) port=587 ;; esac
  given="$(part 7)"
  user="$(decoded "$(part 2)")"
  email="      - to: $(quoted "$ALERT_EMAIL_TO")
        from: $(quoted "${EMAIL_FROM:-centrava@localhost}")
        smarthost: $(quoted "$host:${given:-$port}")
        require_tls: true
        send_resolved: RESOLVED
        headers:
          Subject: '{{ if eq .Status \"firing\" }}[Centrava] {{ or .CommonAnnotations.summary .CommonLabels.alertname }}{{ else }}[Centrava] Resolved: {{ .CommonLabels.alertname }}{{ end }}'"
  [ -z "$user" ] || email="$email
        auth_username: $(quoted "$user")
        auth_password: $(quoted "$(decoded "$(part 4)")")"
fi

{
  cat <<'ROUTES'
route:
  receiver: people
  group_by: [alertname]
  group_wait: 30s
  group_interval: 5m
  repeat_interval: 4h
  routes:
    - receiver: heartbeat
      matchers: [severity="heartbeat"]
      group_wait: 0s
      repeat_interval: 5m
    # Something happened: said once, and never followed by "Resolved" (alerts.yml explains).
    - receiver: people-once
      matchers: [once="true"]
    # Not urgent: together, and at most once a day.
    - receiver: people
      matchers: [severity="ticket"]
      group_wait: 5m
      repeat_interval: 24h

# The cause is enough: its consequences would only be noise.
inhibit_rules:
  - source_matchers: [alertname="ServiceDown", job="indexer"]
    target_matchers: ['alertname=~"Indexer.*|DepositsCreditedLate"']
  - source_matchers: [alertname="IndexerDependencyDown"]
    target_matchers: ['alertname=~"IndexerNoProcessor|IndexerLagHigh|RpcSlow|DepositsCreditedLate"']
  - source_matchers: [alertname="IndexerStreamHalted"]
    target_matchers: [alertname="IndexerLagHigh"]

receivers:
ROUTES
  for receiver in people people-once; do
    if [ "$receiver" = people ]; then resolved=true; else resolved=false; fi
    echo "  - name: $receiver"
    [ -z "$email" ] || printf '    email_configs:\n%s\n' "$email" | sed "s/send_resolved: RESOLVED/send_resolved: $resolved/"
    [ -z "${ALERT_WEBHOOK_URL:-}" ] ||
      printf '    webhook_configs:\n      - url: %s\n        send_resolved: %s\n' "$(quoted "$ALERT_WEBHOOK_URL")" "$resolved"
  done
  echo '  - name: heartbeat'
  [ -z "${ALERT_HEARTBEAT_URL:-}" ] ||
    printf '    webhook_configs:\n      - url: %s\n        send_resolved: false\n' "$(quoted "$ALERT_HEARTBEAT_URL")"
} > "$config"

[ -n "$email${ALERT_WEBHOOK_URL:-}" ] ||
  echo "alertmanager: ALERT_EMAIL_TO and ALERT_WEBHOOK_URL are empty: alerts are shown in Grafana, but sent to nobody" >&2
amtool check-config "$config" > /dev/null
[ "${1:-}" != check ] || exit 0
exec /bin/alertmanager --config.file="$config" --storage.path=/alertmanager --cluster.listen-address=
