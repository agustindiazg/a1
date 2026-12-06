#!/bin/sh
# Consistent SQLite snapshot (safe while the app is writing).
#   backup.sh          nightly, from /etc/cron.d/a1-backup: todo-<date>.db.gz, the last 7 days are kept
#   backup.sh <name>   e.g. pre-deploy-<sha>, taken by every deploy before the new build runs its
#                      migrations: <name>.db.gz, the last 10 pre-deploy snapshots are kept
# The droplet's own weekly backups include these.
set -eu
DIR=/srv/a1/backups
OUT="$DIR/${1:-todo-$(date -u +%Y-%m-%d)}.db"
sqlite3 /srv/a1/data/todo.db ".backup '$OUT'"
gzip -f "$OUT"
find "$DIR" -name 'todo-*.db.gz' -mtime +7 -delete
ls -1t "$DIR"/pre-deploy-*.db.gz 2>/dev/null | tail -n +11 | xargs -r rm --
