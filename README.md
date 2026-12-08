<img src="assets/icon.svg" width="64" height="64" alt="">

# A1 Todo

A multi-user todo app (installable PWA) where changes show up live on every device.
Mark a task done on your phone, and it updates right away on your laptop and for everyone the project is shared with.

- **TypeScript everywhere.** The server runs `.ts` directly on Node 22.18+ (built-in type stripping, no compile step). The web app is built with Vite.
- **UI:** [UI SDK](https://ui-sdk.dev) (`@ui-sdk/react`) components, themed to look like shadcn/ui with Tailwind CSS v4.
- **Server without dependencies.** It uses only Node built-ins: `node:http`, `node:sqlite` and `node:crypto`.
- **Multi-user from day one.** Accounts, private projects, and sharing a project with other users by username.
- **Guest mode.** "Try it as a guest" creates a random `guest_xxxxxxxx` account with a few starter tasks and signs it in, with no form to fill. It's handy for demos and for testing with several users: open a few private windows.

### Guest accounts

- `POST /api/guest` creates a normal user with `is_guest = 1` and no password (`password_hash = ""`), so password login always fails for it. The session cookie is the only way in (30 days).
- The `guest_` username prefix (and `guest.` / `guest-`) is reserved: sign-up and renames reject it.
- Guests can share projects and be invited like anyone else.
- Signing out of a guest account asks for confirmation, because the account can't be signed into again. Its first option is "Save account".
- **Saving a guest account** (`POST /api/me/upgrade`, Settings › Account) sets a username, password and optional email on the same user row and clears `is_guest`, so its projects, tasks and shares stay.

### Project settings

"Project settings" (project menu) has two groups. **For everyone:** name, one emoji icon and a color (both stored apart from the name), and who can invite (the owner picks "Any member" or "Only me"; switching to "Only me" replaces the invite link so old copies stop working). **Just for me:** how completed tasks show, mute, archive, push. On the server every project permission goes through one function, `can(user, project, action)`, with a per-member `role` column ready for future roles. Settings › Preferences also has "Open on start" (last project, Today, Upcoming or Assigned to me).

### Accounts and settings

`/settings` has Profile (photo, display name, username), Account (email, password), Devices (signed-in sessions), Notifications, API tokens, Preferences (theme, density, language, default completed-tasks mode) and a Danger zone: export your data as JSON, or delete the account (shared projects you own pass to their longest-standing member; the confirmation shows exactly what will happen). Guests inactive for 30 days are deleted automatically.

- **Usernames can change any time** (if free). Everything references users by id, so nothing needs migrating; always key on `id`, never on `username`. Inviting from search sends the user id for the same reason.
- **Profile changes are live:** a `user` SSE event reaches everyone who shares a project with that person; a `me` event reaches their own devices. Email is private and never sent to anyone else.
- **Photos** are cropped and resized in the browser (256×256 WebP) and stored in SQLite. The server checks the type by magic bytes and the size while streaming, and serves a photo only to its owner and people who share a project with them.
- **Changing the password** signs out every other session (live). API tokens keep working; account endpoints reject API tokens.
- **Rate limits** are per IP and per account. Set `TRUST_PROXY` (`1` or `cloudflare`, see the table below) only when running behind such a proxy; otherwise forwarding headers are ignored so they can't be used to dodge limits.

## Project layout

```
server/        Node HTTP server: API, auth, live events, serves dist/
shared/        Types shared by server and client (API + event payloads)
web/           Vite + React app
  src/components/ui/   shadcn-style wrappers (Button, Card, Badge, Toaster, Confirm)
  src/components/      App screens (AuthScreen, Sidebar, ProjectView, TaskItem, dialogs)
  src/lib/store.ts     Client state + live sync
  public/              PWA manifest, service worker, icon
test/          End-to-end tests (real server, multiple clients)
e2e/           Browser UI tests (Playwright, Chromium)
```

## Run it

```sh
npm install
npm run dev        # API on :3000 + Vite on http://localhost:5173 (proxies /api)
npm test           # realtime + auth end-to-end tests
npm run test:ui    # browser UI tests (see below)
npm run typecheck
npm run lint       # oxlint (type-aware); fails on findings beyond lint-baseline.json, which only shrinks
npm run measure    # LOC and branch count per area
npm run build && npm start   # production: one process serves everything on :3000
```

To try live sync, open the app in two browsers (or a normal and a private window), sign in as two users,
share a project from one to the other, and toggle tasks.

### Browser UI tests

`npm run test:ui` drives the real app in headless Chromium: sign up and sign in, tasks (create, edit,
complete, subtasks, delete and undo, clear completed, uncheck all), projects, smart views and their
URLs (deep links, back/forward, reload), notes that become tasks, and sign out. Each test signs up its
own `samwise_ui_<date>_<random>` account and deletes it afterwards.

```sh
npx playwright install chromium   # once
npm run test:ui                   # builds, starts a local server on :4399 with a throwaway in-memory database
A1_UI_BASE_URL=https://a1-dev.cientocincostudio.com npm run test:ui   # the same tests against the dev deploy
```

`A1_UI_BASE_URL` only accepts the dev host (the tests create and delete accounts). `A1_UI_PORT` changes the
local port. Sign-up is rate limited to 50 per 15 minutes per IP and a run uses about ten accounts, so don't
loop the suite more than four times in a row against one server.

### Test the administration panel locally

Build the web app and run a separate instance on loopback with its own SQLite file.

```sh
npm run build
BIND_HOST=127.0.0.1 PORT=3100 DATABASE_PATH=data/admin-local.db npm start
```

Sign up through the app. To bootstrap the first administrator, open the local database with
`sqlite3 data/admin-local.db`, identify the account, and substitute its numeric ID below.

```sql
SELECT id, username FROM users WHERE is_guest = 0;
UPDATE users SET super_admin = 1 WHERE id = <account_id> AND is_guest = 0 AND suspended = 0;
```

Reload the app and open Administration in the sidebar or mobile Profile. Manage subsequent
administrators under Users. The overview separates registered accounts from guests. The daily
creation chart includes both account types and counts starter tasks created for guests. Current task and note totals exclude
trash. Daily creations use UTC and preserve counts after deletion. Dates before the migration
include only records still present when the migration ran.

## UI components

Components come from `@ui-sdk/react` (Button, Input, Field, PasswordInput, Checkbox, Dialog, AlertDialog,
Drawer, Menu, Combobox, Collapsible, Avatar, Toast). UI SDK provides the behavior and accessibility. Its `web.css`
supplies a base look, and `web/src/styles.css` sets the shadcn "neutral" theme through its `--ui-*` tokens
and makes those tokens available to Tailwind (`bg-background`, `text-muted-foreground`, …).

UI SDK has no Card, Badge or Sidebar, because those are just layout. They're written as shadcn-style Tailwind
components in `web/src/components/ui/`. `buttonVariants()` applies shadcn's button looks to any ui-sdk
trigger, such as `<DialogClose className={buttonVariants({ variant: "outline" })}>`.

UI SDK is in **beta** (`0.1.0-beta.x`), so its APIs may still change.

## Links

Use **Links** or **New link** in the desktop command palette, or **A1** in any iOS app's share sheet. Save a URL privately or choose a project; a project's **Links** section also lets you save directly into it. Private links are visible only to you. Project links are visible to members, and project editors can move or delete them. Deleted links stay in the trash for 24 hours. The server never visits the URL; the host is the default title.

- **In notes:** a `- 🔗 [Title](https://…)` line (or `- 🔗 https://…`) is a saved link, the way a checkbox line is a task. Saving the note saves the link in the note's place and writes its id back (`^l45`); editing the line changes the link, removing it trashes the link, and changing the link in Links rewrites the line. Ordinary Markdown links stay plain text.
- **Agents:** MCP tools `list_links`, `save_links`, `update_link`, `delete_link`, `restore_link`; the server's instructions tell agents to save URLs there, never as task titles. API tokens read links with `read` and change them with `notes:write`.
- **Agent parity:** `test/agent-parity.test.ts` fails when an API resource or a kind of user data has no MCP tools and no stated reason to be app-only, so a new feature can't ship invisible to agents again.

### Temporary UAT for mobile testing

[Deploy the Links branch to Render](https://render.com/deploy?repo=https%3A%2F%2Fgithub.com%2Fagustindiazg%2Fa1%2Ftree%2Fpoc%2Flinks).
Create a new Free service and set `A1_UAT_KEY` to a unique access key of at least 16 printable ASCII characters (no spaces). On the assigned HTTPS URL, enter username `uat` and that key, then use A1's guest mode. The separate SQLite database contains no production data and is lost when Render replaces the free instance. Do not reuse production passwords or import real data.

## Tags

Tasks, notes and links can carry tags: free-form labels (up to 64 characters, matched ignoring case) that group items of different kinds. Projects have none of their own. A project page's sort/filter menu filters its tasks, notes and links by tag. Each item keeps its own tags, so moving or deleting it follows the item's own rules, and suggestions only show tags from places you can see.

- **Colors:** every tag has one of the project colors, per place: a project's tags share their colors with its members, and your private notes and links have their own. Until someone picks one, a tag's color comes from its name (`defaultTagColor` in `shared/tags.ts`, mirrored in `Tags.swift`), so it looks the same everywhere. Pick a color when creating a tag (**New tag…**), or later from **Tag colors…** in a tag menu or a project's filter menu.
- **Agents:** `tags` when creating (`add_tasks`, `create_note`, `save_links`), `addTags`/`removeTags` on `update_task(s)`, `update_note` and `update_link`, a `tag` filter on `get_tasks`, `list_notes` and `list_links`, `list_tags` (with colors) to reuse the labels already in use, and `set_tag_color`.
- **API:** `PATCH /api/{tasks,notes,links}/:id/tags` with `{ tag, action: "add" | "remove" }` or `{ add: [], remove: [] }`, `GET /api/tag-suggestions?projectId=`, and `PATCH /api/projects/:id/tag-colors` or `/api/me/tag-colors` with `{ tag, color }` (`color: null` for the default; `projects:write`). Tokens need the same scope as editing the item.

## How live sync works

```
 device A ──PATCH /api/tasks/7──▶  server ──writes──▶ SQLite
                                     │
                                     └─ SSE "task" event ──▶ every open device of every project member
```

- Writes are plain JSON `fetch` calls. The UI updates optimistically and rolls back if the request fails.
- Each device keeps a **Server-Sent Events** stream open at `/api/events`. After every write, the server pushes the changed task or project to all members of that project. Event payloads are typed in `shared/types.ts`.
- Each time the stream connects or reconnects (and when a backgrounded mobile tab becomes visible again), the client loads a full snapshot from `/api/state`, so a device that was offline never misses changes.
- When someone else completes a task on a shared project, the row is highlighted briefly and a toast shows who did it.

## Data model

`users` · `sessions` (HttpOnly cookie, 30 days) · `projects` (with an owner) · `project_members` · `tasks` (records `created_by` and `completed_by`)

Every project, including a user's default "My tasks", is shared through `project_members`, so there is a single permission check: *is this user a member of the project?*

### Notes

Tasks have no description: a task is something you complete, and its context lives in a note, with the task as one of the note's checkbox lines ("Create note" on any task makes one). `notes` are Markdown pages that live in a project (every member reads and edits them) or in no project (private to their owner). The Markdown body is the only source of truth, so what an agent writes over the API is exactly what people see.

- **Writes:** replace the whole body (needs `baseRevision`; a stale one gets `409` with the current note), apply `edits` (`oldText` → `newText`, each matching exactly once), or `append` (optionally under a heading). Every write bumps `revision`.
- **History:** `note_revisions` keeps one entry per editing session and author (an agent's changes are always their own entry), so any change can be reverted.
- **Search:** SQLite FTS5 (`notes_fts`) over titles and bodies, accents ignored.
- **Live:** `note` events carry metadata only; clients refetch the body when `revision` moves. Deleted notes can be restored for 24 hours.
- API tokens need the `notes:write` scope to write. Tokens limited to some projects never see private notes.
- **Web editor:** CodeMirror 6 over the Markdown itself, with a live preview (markup hidden off the line you're on, clickable checkboxes). Task and link ids stay out of the text as markers on their lines and are written back on save. It saves as you type; when the note changed elsewhere it merges line by line (`shared/text-merge.ts`) instead of overwriting. Loaded on first use, so it doesn't weigh on the rest of the app.

## Deploy

**Before starting the server**, configure `TRUST_PROXY` so per-IP rate limits use the client’s address. Choose the setting that matches how requests reach the app.

- Behind one trusted proxy that appends the client IP to `X-Forwarded-For` (for example, a single Fly.io or Railway proxy), set `TRUST_PROXY=1`.
- If all requests reach the origin through Cloudflare, set `TRUST_PROXY=cloudflare` to use `CF-Connecting-IP`.
- If clients connect directly to the server, leave `TRUST_PROXY` unset.

```sh
docker build -t a1-todo .
docker run -p 3000:3000 -v a1data:/data a1-todo
```

The server needs a **persistent disk** for the SQLite file (`DATABASE_PATH`, default `data/todo.db`).
This image runs as-is on Fly.io (attach a volume at `/data`), Railway (add a volume), or any VPS.
Serve it over HTTPS: browsers only install a PWA and run its service worker on HTTPS (or localhost).

| Env var         | Default        |                                            |
|-----------------|----------------|--------------------------------------------|
| `PORT`          | `3000`         |                                            |
| `DATABASE_PATH` | `data/todo.db` | `:memory:` for throwaway runs              |
| `NODE_ENV`      | –              | `production` sets the `Secure` cookie flag |
| `TRUST_PROXY`   | –              | `1` behind one proxy/load balancer (Fly, Railway…): the client IP is the rightmost `X-Forwarded-For` entry. `cloudflare` behind Cloudflare: use `CF-Connecting-IP`. Without it, every user behind the proxy shares one IP for rate limits |

### Scaling beyond one instance

Live events are fanned out in memory, so run **a single instance** for now; that comfortably covers thousands of connected devices.
To scale out, move to Postgres and replace `sendTo()` in `server/index.ts` with Postgres `LISTEN/NOTIFY` (or Redis pub/sub). The client doesn't change.

## Not done yet

- **Email (Phase 4):** verification and password recovery via Resend. Until then, a forgotten password can't be recovered.
- **Merging a guest into an existing account** (shown as "Coming soon").
- Not yet checked on a real phone: bottom sheets and touch gestures were only tested in headless Chrome.
- Some older UI strings (share dialog, sidebar labels) are still English-only.
- Bundle size: ~225 KB gzipped for the main chunk (Settings is split out).

Full plan: "A1 Todo: plan de cuenta de usuario y ajustes".
