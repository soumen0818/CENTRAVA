#!/bin/sh
# Runs in the `backup` container: one compressed dump a day, the newest BACKUP_KEEP are kept.
#   backup.sh loop     what the container does
#   backup.sh once     one backup now (scripts/selfhost.sh backup)
#   backup.sh extra    one backup now, removing none: before a restore, whose file may be the oldest
#   backup.sh restore FILE   replaces the database (scripts/selfhost.sh restore, which stops the services)
# A dump is written under another name first, so a file called centrava-*.dump is always complete.
set -eu
umask 077

# For Prometheus (through Caddy): when the last good backup was made, and how full the disk is.
report() {
  newest="$(ls -1r /backups | grep -E '^centrava-[0-9]{8}T[0-9]{6}Z\.dump$' | head -n 1 || true)"
  {
    if [ -n "$newest" ]; then
      echo "# TYPE centrava_backup_last_success_timestamp_seconds gauge"
      echo "centrava_backup_last_success_timestamp_seconds $(stat -c %Y "/backups/$newest")"
      echo "# TYPE centrava_backup_size_bytes gauge"
      echo "centrava_backup_size_bytes $(stat -c %s "/backups/$newest")"
    fi
    echo "# TYPE centrava_disk_size_bytes gauge"
    echo "centrava_disk_size_bytes $(df -P -B1 /backups | awk 'NR == 2 { print $2 }')"
    echo "# TYPE centrava_disk_free_bytes gauge"
    echo "centrava_disk_free_bytes $(df -P -B1 /backups | awk 'NR == 2 { print $4 }')"
  } > /metrics/.server.prom
  chmod 644 /metrics/.server.prom
  mv /metrics/.server.prom /metrics/server.prom
}

dump() {
  # One at a time, so that two never choose the same name.
  exec 9> /backups/.lock
  flock 9
  name="centrava-$(date -u +%Y%m%dT%H%M%SZ).dump"
  # Two in the same second: never write over a backup.
  while [ -e "/backups/$name" ]; do
    sleep 1
    name="centrava-$(date -u +%Y%m%dT%H%M%SZ).dump"
  done
  pg_dump --format=custom --no-password --file="/backups/.$name.part" centrava
  # Reading its table of contents proves that the file can be opened.
  pg_restore --list "/backups/.$name.part" > /dev/null
  mv "/backups/.$name.part" "/backups/$name"
  echo "backup: wrote $name ($(du -h "/backups/$name" | cut -f1))"
}

remove_old() {
  # 0 or a typing mistake must never remove the backup that was just made.
  case "$BACKUP_KEEP" in "" | *[!0-9]* | 0*) echo "backup: BACKUP_KEEP must be 1 or more; removed nothing" >&2; return ;; esac
  # Names sort by time. Everything after the newest BACKUP_KEEP goes; only names of our own form.
  ls -1r /backups | grep -E '^centrava-[0-9]{8}T[0-9]{6}Z\.dump$' | tail -n "+$((BACKUP_KEEP + 1))" |
    while read -r old; do
      rm -- "/backups/${old:?}"
      echo "backup: removed $old"
    done
}

case "${1:-}" in
  once) dump; remove_old; report ;;
  extra) dump; report ;;
  loop)
    while true; do
      # A restart does not make another one: only when the newest is a day old.
      if [ -z "$(find /backups -name 'centrava-*.dump' -mmin -1430 | head -n 1)" ]; then
        # Its own process: `set -e` does not stop a function called on the left of `||`.
        sh /backup.sh once || echo "backup: FAILED; trying again in 5 minutes" >&2
      fi
      report || true
      sleep 300 &
      wait $!
    done
    ;;
  restore)
    # Ends open connections, then drops and creates the database with its owner and rights. The roles and
    # their passwords belong to this server and stay.
    psql --dbname postgres --quiet --set ON_ERROR_STOP=1 \
      --command "ALTER DATABASE centrava WITH ALLOW_CONNECTIONS false" \
      --command "SELECT count(pg_terminate_backend(pid)) AS ended FROM pg_stat_activity WHERE datname = 'centrava'"
    pg_restore --dbname postgres --clean --create --exit-on-error "/backups/${2:?}"
    echo "restore: the database is as it was in $2"
    ;;
  *) echo "usage: backup.sh loop|once|extra|restore FILE" >&2; exit 2 ;;
esac
