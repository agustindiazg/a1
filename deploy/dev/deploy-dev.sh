#!/bin/sh
# Deploys the dev environment next to prod: runs on the droplet from /srv/a1/dev, called by
# .github/workflows/deploy-dev.yml after the image `a1-todo:dev` has been loaded.
#
#   deploy-dev.sh <sha> <refresh: 0|1>
#
# refresh=1 (or no dev database yet) replaces dev's data with a fresh, scrubbed snapshot of prod;
# otherwise dev keeps its own data. Either way the new build boots on it, so its migrations run there,
# and live row counts from before and after are compared. Prints a Markdown report on stdout; exits
# non-zero if the app doesn't come up healthy, the database is corrupt, a table disappeared, or (on a
# fresh copy of prod) live rows disappeared.
set -eu
export LC_ALL=C # `join` needs the same order as sqlite's ORDER BY
SHA=$1
REFRESH=${2:-0}
DIR=/srv/a1/dev
PROD_DB=/srv/a1/data/todo.db
DB=$DIR/data/todo.db
cd "$DIR"
mkdir -p data backups
log() { echo "$@" >&2; }

docker network inspect a1-edge >/dev/null 2>&1 || { log "Network a1-edge is missing: deploy prod first."; exit 1; }
DEV_DOMAIN=$(sed -n 's/^A1_DEV_DOMAIN=//p' /srv/a1/.env 2>/dev/null | tail -n 1)
# For docker compose: the app builds its own links from it.
export A1_DEV_DOMAIN="$DEV_DOMAIN"

# Answers when the server inside container $1 is up (busybox wget, as in the image's HEALTHCHECK).
wait_healthy() {
  for _ in $(seq 1 30); do
    if docker exec "$1" wget -qO /dev/null http://127.0.0.1:3000/api/health 2>/dev/null; then return 0; fi
    sleep 2
  done
  return 1
}

# Live rows per table. Soft-deleted rows don't count, nor FTS index internals; tables the server prunes
# on its own (sessions, tokens, idempotency keys) are listed but never fail the check.
EPHEMERAL=" sessions api_tokens oauth_codes oauth_refresh_tokens idempotency_keys mcp_idempotency_keys temporary_passwords push_subscriptions image_deletions link_previews "
counts() {
  for t in $(sqlite3 "$DB" "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"); do
    if [ -n "$(sqlite3 "$DB" "SELECT 1 FROM pragma_table_info('$t') WHERE name = 'deleted_at'")" ]; then
      n=$(sqlite3 "$DB" "SELECT count(*) FROM \"$t\" WHERE deleted_at IS NULL")
    else
      n=$(sqlite3 "$DB" "SELECT count(*) FROM \"$t\"")
    fi
    echo "$t $n"
  done
}
fk_violations() { sqlite3 "$DB" "PRAGMA foreign_key_check" | wc -l | tr -d ' '; }

# Stop dev first, so the database is quiet while it's counted (and possibly replaced).
docker compose stop a1-dev-app >/dev/null 2>&1 || true

FRESH=0
if [ "$REFRESH" = 1 ] || [ ! -f "$DB" ]; then
  FRESH=1
  if [ -f "$DB" ]; then
    OLD="backups/dev-$(date -u +%Y%m%dT%H%M%SZ).db"
    sqlite3 "$DB" ".backup '$OLD'"
    gzip -f "$OLD"
    ls -1t backups/dev-*.db.gz | tail -n +4 | xargs -r rm --
  fi
  NEW=data/todo.db.new
  rm -f "$NEW"
  sqlite3 "$PROD_DB" ".backup '$NEW'"
  # Never let dev reach real people: no push subscriptions (dev's reminder loop would notify your
  # phones twice) and its own VAPID keys; no API/OAuth tokens, so no client keeps talking to dev by
  # mistake. Sessions and passwords stay: prod cookies don't reach this domain, the logins still work.
  for t in push_subscriptions api_tokens oauth_refresh_tokens oauth_codes; do
    if [ -n "$(sqlite3 "$NEW" "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '$t'")" ]; then
      sqlite3 "$NEW" "DELETE FROM $t"
    fi
  done
  sqlite3 "$NEW" "DELETE FROM server_config WHERE key IN ('vapid_public_key', 'vapid_private_key')"
  rm -f "$DB" "$DB-wal" "$DB-shm"
  mv "$NEW" "$DB"

  # Baseline: boot the build prod runs right now on the copy (offline), so its boot-time cleanup of old
  # soft-deleted rows and inactive guests is already done; what changes after that is the new build.
  docker rm -f a1-dev-baseline >/dev/null 2>&1 || true
  docker run -d --name a1-dev-baseline --network none -e NODE_ENV=production -e DATABASE_PATH=/data/todo.db \
    -v "$DIR/data:/data" a1-todo:latest >/dev/null
  BASELINE_OK=0
  if wait_healthy a1-dev-baseline; then BASELINE_OK=1; fi
  docker stop a1-dev-baseline >/dev/null
  docker rm a1-dev-baseline >/dev/null
  [ "$BASELINE_OK" = 1 ] || { log "The prod build did not boot on the copy of prod."; exit 1; }
fi

counts >/tmp/a1-dev-before
FK_BEFORE=$(fk_violations)

docker compose up -d --remove-orphans >&2
APP=$(docker compose ps -q a1-dev-app)

STATUS=0
echo "### Dev deploy \`$SHA\`"
echo
if [ -n "$DEV_DOMAIN" ]; then echo "https://$DEV_DOMAIN"; echo; fi
if [ "$FRESH" = 1 ]; then
  echo "**Data:** fresh copy of prod ($(date -u '+%Y-%m-%d %H:%M UTC'))"
else
  echo "**Data:** dev's own data (kept). Add \`[refresh-db]\` to the commit message for a fresh copy of prod."
fi
echo
if ! wait_healthy "$APP"; then
  echo "**The app did not come up healthy.** Last log lines:"
  echo
  echo '```'
  docker compose logs --tail 60 a1-dev-app 2>&1
  echo '```'
  exit 1
fi

# Through prod's Caddy, as the browser sees it (the first deploy also waits for the HTTPS certificate).
if [ -n "$DEV_DOMAIN" ]; then
  REACHABLE=0
  for _ in $(seq 1 20); do
    if curl -fsS -o /dev/null "https://$DEV_DOMAIN/api/health"; then REACHABLE=1; break; fi
    sleep 3
  done
  if [ "$REACHABLE" != 1 ]; then
    echo "**The app is up but https://$DEV_DOMAIN/api/health doesn't answer** (Caddy, DNS or certificate)."; echo
    STATUS=1
  fi
fi

counts >/tmp/a1-dev-after
INTEGRITY=$(sqlite3 "$DB" "PRAGMA integrity_check" | head -n 5)
FK_AFTER=$(fk_violations)

# Only the tables that changed; on kept dev data, fewer rows are flagged but don't fail (dev data drifts).
join -a 1 -a 2 -e - -o 0,1.2,2.2 /tmp/a1-dev-before /tmp/a1-dev-after >/tmp/a1-dev-diff
TABLES=$(wc -l </tmp/a1-dev-diff | tr -d ' ')
ROWS=""
LOST=""
while read -r t before after; do
  if [ "$before" = "$after" ]; then continue; fi
  if [ "$before" = - ]; then note="new table"
  elif [ "$after" = - ]; then note="**dropped**"
  elif [ "$after" -lt "$before" ]; then note="**fewer rows**"
  else note="more rows"
  fi
  if echo "$EPHEMERAL" | grep -q " $t "; then
    note="$note (pruned by the server, ok)"
  elif [ "$note" = "**dropped**" ] || { [ "$note" = "**fewer rows**" ] && [ "$FRESH" = 1 ]; }; then
    LOST="$LOST $t"
  fi
  ROWS="$ROWS| $t | $before | $after | $note |
"
done </tmp/a1-dev-diff
rm -f /tmp/a1-dev-before /tmp/a1-dev-after /tmp/a1-dev-diff

if [ -z "$ROWS" ]; then
  echo "Row counts: no changes in $TABLES tables."
else
  echo "| Table | Before | After | |"
  echo "|---|--:|--:|---|"
  printf '%s' "$ROWS"
  echo
  echo "Other tables unchanged ($TABLES in total)."
fi
echo
if [ -n "$LOST" ]; then
  echo "**Live rows disappeared in:$LOST.** A migration may be losing data."
  STATUS=1
fi
if [ "$INTEGRITY" != ok ]; then
  echo "**integrity_check failed:**"; echo '```'; echo "$INTEGRITY"; echo '```'; STATUS=1
else
  echo "integrity_check: ok"
fi
if [ "$FK_AFTER" -gt "$FK_BEFORE" ]; then
  echo "**Foreign key violations went from $FK_BEFORE to $FK_AFTER.**"; STATUS=1
else
  echo "Foreign key violations: $FK_AFTER (before: $FK_BEFORE)"
fi

# Keep the last 3 dev images.
docker image ls a1-todo --format '{{.Tag}}' | grep '^dev-' | tail -n +4 | xargs -r -I{} docker rmi a1-todo:{} >/dev/null 2>&1 || true
exit $STATUS
