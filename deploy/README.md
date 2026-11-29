# Deploy: DigitalOcean droplet

One droplet (Ubuntu 24.04, NYC3) runs the app container behind Caddy. Everything lives in `/srv/a1`:

```
/srv/a1/docker-compose.yml   from deploy/ (copied on every deploy)
/srv/a1/Caddyfile            from deploy/
/srv/a1/backup.sh            from deploy/
/srv/a1/.env                 server-only settings (A1_DOMAIN, VAPID_SUBJECT), see env.example
/srv/a1/data/todo.db         the SQLite database
/srv/a1/backups/             nightly snapshots (7 days), cron in /etc/cron.d/a1-backup (06:30 UTC)
```

- **HTTP by IP** always works (`http://<droplet-ip>`). **HTTPS** is automatic once `A1_DOMAIN` is set and its
  A record points at the droplet; plain HTTP on that domain then redirects to HTTPS.
  Installing the PWA, the service worker and push notifications need the HTTPS domain.
- The droplet's firewall (ufw) allows only 22, 80 and 443. SSH is key-only; deploys use the `deploy` user.
- Single instance on purpose: live events are fanned out in memory.

## Deploying

Every push to `main` runs `.github/workflows/deploy.yml`: tests, builds the image on GitHub, streams it to the
droplet over SSH (`docker save | docker load`), copies `deploy/*` and runs `docker compose up -d`, then checks
`/api/health`. It needs three repository secrets:

| Secret | Value |
|---|---|
| `DEPLOY_HOST` | droplet IP |
| `DEPLOY_SSH_KEY` | private key allowed for `deploy@` |
| `DEPLOY_KNOWN_HOSTS` | `ssh-keyscan -t ed25519 <ip>` output |

## Common tasks

```sh
ssh deploy@<ip>
cd /srv/a1
docker compose ps                       # status (app shows "healthy")
docker compose logs -f app              # app logs
docker compose restart app              # restart (clients reconnect on their own)

# Turn on HTTPS for a subdomain (after adding its A record in Squarespace DNS):
echo 'A1_DOMAIN=todo.example.com' >> .env && docker compose up -d

# Roll back to a previous image (tags are the short commit SHA):
docker image ls a1-todo
docker tag a1-todo:<sha> a1-todo:latest && docker compose up -d app

# Restore a backup:
docker compose stop app
gunzip -c backups/todo-YYYY-MM-DD.db.gz > data/todo.db && rm -f data/todo.db-wal data/todo.db-shm
docker compose start app
```
