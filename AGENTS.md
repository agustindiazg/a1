# Working on A1 Todo

A1 has a Node/SQLite server, a React PWA, native Apple clients and an MCP interface.
Run commands from the repository root unless a guide says otherwise.

## Start here

- Check `git status --short --branch` and preserve unrelated work. Find the existing behavior and its test before editing.
- Use Node 22.23 like CI (`nvm use` if available). Run `npm ci` on a fresh checkout or after the lockfile changes.
- Run `npm run doctor` to diagnose setup problems, even before installing dependencies.
- For manual testing, run `DATABASE_PATH=:memory: npm run dev` and open the printed **A1 web** URL. Each linked worktree gets its own hostname and automatic ports. Leave other checkouts running. A restart clears in-memory data. The default `data/todo.db` persists in this checkout and migrates on startup.
- For changes under `ios/`, read [Apple build and UI rules](ios/CLAUDE.md) and [Apple setup and tests](ios/README.md) first.

## Find the change

| Area | Start with | Focused tests under `test/` |
| --- | --- | --- |
| HTTP routes, permissions, live events | `server/routes/` (domain handlers), `server/index.ts` (registration and remaining handlers), `server/router.ts` (route access), `server/permissions.ts` (project actions), `shared/types.ts` | `tokens.test.ts`, `project-settings.test.ts`, `realtime.test.ts`, `id-probing.test.ts` |
| Projects, members and invites | `server/projects.ts` (shared settings, preferences and membership), `server/routes/projects.ts`, `server/routes/sharing.ts` | `project-settings.test.ts`, `mcp-http.test.ts`, `realtime.test.ts`, `scopes.test.ts` |
| Task writes shared by HTTP, MCP and notes | `server/task-input.ts` (accepted fields), `server/task-writes.ts` (validation and SQL), `server/task-schedule.ts` (reminders and recurrence), `server/task-service.ts` (transactions and events), `server/tags.ts` | `mcp-http.test.ts`, `task-update.test.ts`, `note-tasks.test.ts`, `power-features.test.ts`, `tags.test.ts` |
| Task and subtask routes | `server/routes/tasks.ts`, `server/routes/subtasks.ts`, `server/tasks.ts`, `server/task-ops.ts` (client retries) | `task-update.test.ts`, `client-op-keys.test.ts`, `power-features.test.ts` |
| HTTP bodies and input validation | `server/http.ts`, `server/validation.ts` | `validation.test.ts`, `decoders.test.ts`, `account.test.ts` |
| SQLite schema and migrations | `server/db.ts` | `migration.test.ts` |
| MCP and OAuth | `server/mcp.ts`, `server/oauth.ts` | `mcp*.test.ts`, `agent-parity.test.ts`, `oauth.test.ts` |
| Notes, linked tasks and links | `server/notes.ts`, `server/routes/notes.ts`, `server/routes/links.ts`, `shared/note-lines.ts`, `web/src/lib/note-*.ts` | `note*.test.ts`, `links.test.ts`, `web-note-*.test.ts` |
| Saved images | `server/images.ts` (access, limits, cleanup), `server/storage.ts` (signed R2 URLs), `server/image-board.ts` and `server/image-board-service.ts` (places on the Canvas), `server/routes/images.ts`, `web/src/components/ImagesBrowser.tsx`, `ImagesStage.tsx` (full screen) and `ImageCanvas.tsx`, `web/src/lib/image-board.ts` (its geometry), `image-positions.ts` (moves and live events), `ios/A1Kit/Sources/A1Kit/Images.swift` and `ImageBoard.swift` | `images.test.ts`, `image-thumbnails.test.ts`, `image-board.test.ts`, `web-image-*.test.ts` |
| Link previews | `server/link-previews.ts` (which links, retries, limits), `server/public-fetch.ts` (requests to addresses people typed: public internet only), `server/page-image.ts` (reads the page and the picture) | `link-previews.test.ts` |
| Web live sync | `web/src/lib/live-sync.ts` (connection and retries), `store-events.ts` (event handlers), `shared/types.ts` (event payloads) | `web-store-live.test.ts`, `web-store-model.test.ts`, `realtime.test.ts` |
| Web state and offline writes | `web/src/lib/store.ts`, `store-entities.ts` (snapshot and profile updates), `outbox.ts` (write order, replay and retries), `offline.ts` (IndexedDB), `temp-ids.ts`, `api-paths.ts` | `web-store-*.test.ts`, `web-outbox.test.ts`, `web-temp-ids.test.ts` |
| Web screens and navigation | `web/src/App.tsx`, `web/src/components/`, `web/src/lib/router.ts` | `web-view-route.test.ts` and browser specs in `e2e/` |
| Native clients | `ios/A1Kit/` for models and sync, `ios/A1/Sources/` for SwiftUI | `api-contract.test.ts` plus Swift and UI tests under `ios/` |

## Architecture and conventions

- The server runs TypeScript directly with Node built-ins. Use erasable syntax and explicit `.ts` extensions in Node imports. The runtime image has no `node_modules`.
- Web and server can both import `shared/`. Neither imports the other, and shared imports neither. Reuse helpers and validate unknown input with guards such as those in `shared/decode.ts`.
- Register domain routes explicitly from `server/index.ts`. Match the route's access model (`route` with a token scope, `sessionRoute` or `publicRoute`). Use `can` / `requireCan` for project actions. Test both allowed and denied access.
- Ids are small and guessable. A missing row and one the caller can't see must answer the same 404 (`requireTask`, `requireNote`, `requireImage`). Anything reachable without a session carries a random secret. List new `:id` routes and id-taking MCP tools in `test/id-probing.test.ts`.
- Classify new API resources and exported data in `test/agent-parity.test.ts`. List the tools from `server/mcp.ts` or explain why the data is app-only.
- For wire changes, check the HTTP response, `/api/state` snapshot and `/api/events` stream together. Update affected Swift models and contract scenarios. Existing installed apps may still use the old contract.
- Emit task events after the transaction commits. Note edits call `applyTaskUpdate` inside the note transaction and publish their own events. Record retry keys in the same transaction as the write.
- Keep temporary IDs out of network requests. Preserve `clientOpId` across retries and check what happens when a live event arrives before the response.
- Reuse `web/src/components/ui/` and add English and Spanish strings together in `web/src/lib/i18n.ts`.

## Formatting and guides

- Follow [EditorConfig](.editorconfig). Scope Prettier to the files you intend to format, e.g. `npm run format:check -- test/docs.test.ts`. Avoid unrelated formatting changes.
- Run `npm run docs:check` after changing guides, file paths or npm scripts.

## Verify and hand off

1. Add or update a regression test for changed behavior. Run `npm run test:changed` for the branch and local edits, or `npm run test:changed -- --base HEAD` for uncommitted edits only.
2. Run `npm run check` for TypeScript changes. It covers type checking, Node tests (including lint and Knip) and the web build. Both baselines may only shrink. Tests reject inline lint and type suppressions.
3. Run relevant [browser or native checks](docs/development.md) separately. Apple screen changes need both Mac and iOS builds.
4. Review `git diff --check` and `git status --short`. Report what changed, which checks ran and any unverified behavior. Keep local data, credentials and generated output out of commits.

For deployment work, read [the deployment guide](deploy/README.md). Pushes to `main` and `env/development` can trigger deployments.
