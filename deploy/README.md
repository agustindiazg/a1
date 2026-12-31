# Deploy: DigitalOcean droplet

One droplet (Ubuntu 24.04, NYC3) runs the app container behind Caddy. Everything lives in `/srv/a1`:

```
/srv/a1/docker-compose.yml   from deploy/ (copied on every deploy)
/srv/a1/Caddyfile            from deploy/
/srv/a1/backup.sh            from deploy/
/srv/a1/.env                 server-only settings (A1_DOMAIN, A1_DEV_DOMAIN, VAPID_SUBJECT), see env.example
/srv/a1/data/todo.db         the SQLite database
/srv/a1/backups/             nightly snapshots (7 days), cron in /etc/cron.d/a1-backup (06:30 UTC),
                             and pre-deploy-<sha> snapshots taken by every deploy (last 10)
/srv/a1/dev/                 the dev environment, see below
```

- **HTTP by IP** always works (`http://<droplet-ip>`). **HTTPS** is automatic once `A1_DOMAIN` is set and its
  A record points at the droplet; plain HTTP on that domain then redirects to HTTPS.
  Installing the PWA, the service worker and push notifications need the HTTPS domain.
- The droplet's firewall (ufw) allows only 22, 80 and 443. SSH is key-only; deploys use the `deploy` user.
- Single instance on purpose: live events are fanned out in memory.

## Deploying

Both deployment workflows skip automatic runs for pushes containing only Markdown files
or files under `docs/`. Manual runs remain available. A push containing documentation
and deployable code still runs the workflow.

The [production workflow](../.github/workflows/deploy.yml) watches `main` and also ignores
`ios/**` and `.github/workflows/testflight.yml`. It runs the tests, builds the image on GitHub,
streams it to the droplet over SSH (`docker save | docker load`), copies the deployment files, snapshots
the database (`backups/pre-deploy-<sha>.db.gz`), runs `docker compose up -d`, reloads Caddy and checks
`/api/health`. It uses three repository secrets.

| Secret | Value |
|---|---|
| `DEPLOY_HOST` | droplet IP |
| `DEPLOY_SSH_KEY` | private key allowed for `deploy@` |
| `DEPLOY_KNOWN_HOSTS` | `ssh-keyscan -t ed25519 <ip>` output |

## Dev environment

A second copy of the app runs on the same droplet at `A1_DEV_DOMAIN` (a1-dev.…), for trying things out and
for rehearsing migrations on real data before they reach prod. It is its own compose project (`a1-dev`,
files from `deploy/dev/`, data in `/srv/a1/dev/data/`), served by prod's Caddy over the shared `a1-edge`
network, with `A1_ENV=development`: yellow dev theme, `[DEV]` title, and its own PWA name and icon.

- **Deploy:** push a code change to `env/development` (`git push -f origin HEAD:env/development`), or run
  *Deploy dev* from the Actions tab on any branch. Tests run first, as for prod.
- **Data:** dev keeps its own data between deploys. A push that triggers deployment with `[refresh-db]` in a commit message, or the
  *refresh_data* checkbox, replaces it with a fresh copy of prod (the previous dev database goes to
  `/srv/a1/dev/backups/`, last 3). The copy has no push subscriptions (dev would notify your phones too),
  no VAPID keys and no API/OAuth tokens; accounts, passwords and sessions are kept.
- **Migration check:** the run's summary compares live rows per table before and after the new build
  boots, plus `integrity_check` and foreign keys. On a fresh copy of prod, the "before" is taken after
  booting prod's current build offline, so only the new build's changes show; lost rows fail the run.
  To rehearse a migration exactly as prod will run it, deploy with `[refresh-db]`.

```sh
cd /srv/a1/dev && docker compose logs -f a1-dev-app   # dev logs
cd /srv/a1/dev && docker compose stop                 # turn dev off (prod is unaffected)
```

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

## Running the Docker image

Build from the repository root. This example binds the app to loopback and keeps the SQLite
database in a named volume across restarts.

```sh
docker build -t a1-todo .
docker run -p 127.0.0.1:3000:3000 -v a1data:/data a1-todo
```

Use HTTPS for the deployed app. The PWA and service worker need a secure context.
The [Dockerfile](../Dockerfile) sets the following defaults.

| Variable | Image default | Notes |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port inside the container |
| `DATABASE_PATH` | `/data/todo.db` | Mount persistent storage at `/data`. Outside Docker, Node defaults to `data/todo.db`. |
| `NODE_ENV` | `production` | Cookies use `Secure` by default. Behind a trusted proxy the server checks `X-Forwarded-Proto`. |
| `TRUST_PROXY` | Unset | Leave unset for direct connections. Proxy settings affect per-IP rate limits. |
| `RESEND_API_KEY`, `MAIL_FROM` | Unset | Send password reset emails through Resend. Without them, "Forgot your password?" says email reset isn't set up. |
| `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Unset | Store saved images in Cloudflare R2 ([setup](#image-storage)). Without all four, saving an image says storage isn't set up. |
| `IMAGE_STORAGE_LIMIT_GB` | `9` | Total size of everyone's images. R2's free tier is 10 GB. |
| `LINK_PREVIEWS` | On | With image storage set up, the server visits the links people save to get a picture for their cards. `0` turns it off. Dev is off unless its `.env` says `1`. |
| `MAIL_OUTBOX` | Unset | Local development: write outgoing mail to this file as JSON lines instead of sending it. |

Use `TRUST_PROXY=1` behind a single trusted proxy that appends the client IP to
`X-Forwarded-For`. Use `TRUST_PROXY=cloudflare` only when all requests reach the origin
through Cloudflare, which sets `CF-Connecting-IP`.

### Image storage

Saved images and the pictures on links' cards live in a private [Cloudflare R2](https://developers.cloudflare.com/r2/) bucket. Backups of the
database don't include them.

1. In Cloudflare, create a bucket. Keep public access off.
2. Create an R2 API token with **Object Read & Write**, limited to that bucket.
3. Add the bucket's settings to `/srv/a1/.env` (see [env.example](env.example)) and run `docker compose up -d`.
4. For uploads from a browser, allow the site's origin in the bucket's CORS policy. Apple apps don't need it.

```json
[{ "AllowedOrigins": ["https://todo.example.com"], "AllowedMethods": ["PUT"], "AllowedHeaders": ["Content-Type", "Cache-Control", "If-None-Match"], "MaxAgeSeconds": 3600 }]
```

Dev reads the same variables from `/srv/a1/dev/.env`. It writes and deletes only under `dev/`, so it can share
prod's bucket without touching prod's images, but it counts its own total. Only a server with `NODE_ENV=production`
and without `A1_ENV=development` writes under `images/`; any other uses `dev/`.

Replacing a database loses track of the objects saved since that copy: they stay in the bucket. For dev, which is
refreshed often, add a lifecycle rule in Cloudflare that deletes objects under `dev/` after 30 days. After restoring
prod from a backup, pictures saved later are left under `images/` without a row, and ones deleted for good since then
show as broken. Nothing cleans these up on its own: compare the bucket with
`SELECT storage_key FROM images`, `SELECT thumb_key FROM images` (under `images/thumbs/`) and `SELECT storage_key FROM link_previews` (under `images/previews/`).


Apps upload a thumbnail with each picture. Images saved before that show whole in grids until they get theirs. To make
them, from a Mac (it uses `sips`), once the server has this version:

```bash
npm run images:thumbnails -- ssh deploy@<ip> docker exec -i a1-app-1 node
```

It downloads each picture, stores its thumbnail and skips the ones that have it, so it can be repeated. Apps from
before thumbnails keep saving images without one.

### Scaling beyond one instance

Live events are fanned out in memory, so run **a single instance** for now.
To scale out, move to Postgres and replace `sendTo()` in `server/index.ts` with Postgres `LISTEN/NOTIFY` (or Redis pub/sub). The client doesn't change.

## Temporary Links test environment

The [Render blueprint](../render.yaml) targets the `poc/links` branch. It is separate from the shared dev environment.

[Deploy the Links branch to Render](https://render.com/deploy?repo=https%3A%2F%2Fgithub.com%2Fagustindiazg%2Fa1%2Ftree%2Fpoc%2Flinks).
Create a new Free service and set `A1_UAT_KEY` to a unique access key of at least 16 printable ASCII characters (no spaces). On the assigned HTTPS URL, enter username `uat` and that key, then use A1's guest mode. The separate SQLite database contains no production data and is lost when Render replaces the free instance. Do not reuse production passwords or import real data.
