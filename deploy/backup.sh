#!/bin/sh
# Nightly consistent SQLite snapshot (safe while the app is writing), keeping the last 7 days.
# Installed on the droplet as /etc/cron.d/a1-backup; the droplet's own weekly backups include these.
set -eu
DIR=/srv/a1/backups
OUT="$DIR/todo-$(date -u +%Y-%m-%d).db"
sqlite3 /srv/a1/data/todo.db ".backup '$OUT'"
gzip -f "$OUT"
find "$DIR" -name 'todo-*.db.gz' -mtime +7 -delete
