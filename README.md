<img src="assets/icon.svg" width="64" height="64" alt="">

# A1 Todo

A multi-user todo app (installable PWA) where changes show up live on every device.
Mark a task done on your phone, and it updates right away on your laptop and for everyone the list is shared with.

- **TypeScript everywhere.** The server runs `.ts` directly on Node 22.18+ (built-in type stripping, no compile step). The web app is built with Vite.
- **UI:** [UI SDK](https://ui-sdk.dev) (`@ui-sdk/react`) components, themed to look like shadcn/ui with Tailwind CSS v4.
- **Server without dependencies.** It uses only Node built-ins: `node:http`, `node:sqlite` and `node:crypto`.
- **Multi-user from day one.** Accounts, private lists, and sharing a list with other users by username.
- **Guest mode.** "Try it as a guest" creates a random `guest_xxxxxxxx` account with a few starter tasks and signs it in, with no form to fill. It's handy for demos and for testing with several users: open a few private windows.

### Guest accounts

- `POST /api/guest` creates a normal user with `is_guest = 1` and no password (`password_hash = ""`), so password login always fails for it. The session cookie is the only way in (30 days).
- The `guest_` username prefix is reserved: sign-up rejects it.
- Guests can share lists and be invited like anyone else.
- Signing out of a guest account asks for confirmation, because the account can't be signed into again.
- **Designed to be upgraded later:** turning a guest into a full account only needs to set a username/email/password on the same user row and clear `is_guest`, so its lists, tasks and shares stay. That endpoint isn't built yet.

## Project layout

```
server/        Node HTTP server: API, auth, live events, serves dist/
shared/        Types shared by server and client (API + event payloads)
web/           Vite + React app
  src/components/ui/   shadcn-style wrappers (Button, Card, Badge, Toaster, Confirm)
  src/components/      App screens (AuthScreen, Sidebar, ListView, TaskItem, dialogs)
  src/lib/store.ts     Client state + live sync
  public/              PWA manifest, service worker, icon
test/          End-to-end tests (real server, multiple clients)
```

## Run it

```sh
npm install
npm run dev        # API on :3000 + Vite on http://localhost:5173 (proxies /api)
npm test           # realtime + auth end-to-end tests
npm run typecheck
npm run build && npm start   # production: one process serves everything on :3000
```

To try live sync, open the app in two browsers (or a normal and a private window), sign in as two users,
share a list from one to the other, and toggle tasks.

## UI components

Components come from `@ui-sdk/react` (Button, Input, Field, PasswordInput, Checkbox, Dialog, AlertDialog,
Drawer, Menu, Combobox, Collapsible, Avatar, Toast). UI SDK provides the behavior and accessibility. Its `web.css`
supplies a base look, and `web/src/styles.css` sets the shadcn "neutral" theme through its `--ui-*` tokens
and makes those tokens available to Tailwind (`bg-background`, `text-muted-foreground`, …).

UI SDK has no Card, Badge or Sidebar, because those are just layout. They're written as shadcn-style Tailwind
components in `web/src/components/ui/`. `buttonVariants()` applies shadcn's button looks to any ui-sdk
trigger, such as `<DialogClose className={buttonVariants({ variant: "outline" })}>`.

UI SDK is in **beta** (`0.1.0-beta.x`), so its APIs may still change.

## How live sync works

```
 device A ──PATCH /api/tasks/7──▶  server ──writes──▶ SQLite
                                     │
                                     └─ SSE "task" event ──▶ every open device of every list member
```

- Writes are plain JSON `fetch` calls. The UI updates optimistically and rolls back if the request fails.
- Each device keeps a **Server-Sent Events** stream open at `/api/events`. After every write, the server pushes the changed task or list to all members of that list. Event payloads are typed in `shared/types.ts`.
- Each time the stream connects or reconnects (and when a backgrounded mobile tab becomes visible again), the client loads a full snapshot from `/api/state`, so a device that was offline never misses changes.
- When someone else completes a task on a shared list, the row is highlighted briefly and a toast shows who did it.

## Data model

`users` · `sessions` (HttpOnly cookie, 30 days) · `lists` (with an owner) · `list_members` · `tasks` (records `created_by` and `completed_by`)

Every list, including a user's default "My tasks", is shared through `list_members`, so there is a single permission check: *is this user a member of the list?*

## Deploy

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

### Scaling beyond one instance

Live events are fanned out in memory, so run **a single instance** for now; that comfortably covers thousands of connected devices.
To scale out, move to Postgres and replace `sendTo()` in `server/index.ts` with Postgres `LISTEN/NOTIFY` (or Redis pub/sub). The client doesn't change.

## Not done yet

- Login rate limiting and password reset
- Upgrading a guest to a full account (email + password); rate limiting `POST /api/guest`; cleaning up abandoned guest accounts
- Offline writes (the app shell loads offline, but edits need a connection)
- Drag-to-reorder and due dates
- Code-splitting: the JS bundle is ~170 KB gzipped
