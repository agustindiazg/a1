# Development and testing

Start with the [local setup](../README.md#run-locally) and [code and test map](../AGENTS.md).
Run commands from the repository root.

## Parallel development

Run `npm run dev` in each checkout and open its **A1 web** URL. The API and Vite run in
one watched process on loopback. Ctrl+C stops both. The main checkout prefers API port
3000 and web port 5173. Linked worktrees use stable ports derived from their directory
and a separate `a1-<id>.localhost` hostname, since cookies are shared across ports on the
same host. The launcher falls back to free ports if the preferred ones are busy.

Each checkout uses its own `data/todo.db` by default. Use `DATABASE_PATH=:memory: npm run dev`
for disposable data. To pin ports, use `PORT=3101 A1_WEB_PORT=5201 npm run dev`.
Explicit ports must be available. For a native client expecting port 3000, use
`PORT=3000 npm run dev` or `npm run dev:server`. When running `dev:server` and
`dev:web` separately, set the same API `PORT` in both terminals.

Saving images needs an R2 bucket. `npm run dev:images` runs the API with everything in memory,
pictures included, so no Cloudflare account is needed. Add the web app with
`npm run dev:images -- --web`.

## Environment checks

`npm run doctor` works before `npm ci`. It exits with a failure for an unsupported Node version,
missing SQLite/FTS5 support, a missing Git checkout or incomplete npm dependencies.
It also checks write access for local data, launches headless Chromium when dependencies
are installed, and checks Xcode and XcodeGen on macOS. These optional checks print
warnings. The command does not install packages or open the application database.

## Choosing a check

| Command | Coverage |
| --- | --- |
| `npm run docs:check` | Local Markdown links, headings and npm script names |
| `npm run test:changed` | Selects Node tests for the branch and working tree |
| `npm run check` | Runs the [CI checks](../.github/workflows/ci.yml) in order, stopping on the first failure |
| `npm run typecheck` | TypeScript for web, server, web tests and Playwright |
| `node --test test/links.test.ts test/mcp-links.test.ts` | Example of testing one feature across HTTP and MCP |
| `npm test` | All `test/*.test.ts`, including contracts, architecture, lint, Knip and offline state tests |
| `npm run build` | Production web assets in `dist/` |
| `npm run test:ui` | [Chromium tests](#browser-ui-tests) with a local build and isolated database by default |
| `swift test --package-path ios/A1Kit` | Native package tests on macOS. See [Apple tests](../ios/README.md#tests) for live sync and UI coverage |

For server tests, reuse `startServer()` and `client()` from [test/helpers.ts](../test/helpers.ts).
Each server gets a free port and an in-memory database by default. For web store failures,
[the model test](../test/web-store-model.test.ts) supports `A1_MODEL_SEED` and `A1_MODEL_RUNS` for replay.

### Focused tests

```sh
npm run test:changed -- --list        # preview without running
npm run test:changed -- --base HEAD   # staged, unstaged and untracked edits only
npm run test:changed -- --base main   # branch changes since the common ancestor, plus edits
```

The default base is `origin/main`, then `main`, then `HEAD` if neither exists. The command
uses local Git refs without fetching. [Selection rules](../scripts/test-changed.ts) map paths
to Node suites. Markdown and files under `docs/` select the documentation tests. Files under
`design/` are excluded. Broad changes such as
the main API router, schema, dependencies and unmapped files select the whole suite.
A changed test runs directly. Deleted tests trigger a full run. Browser and native checks
are separate. Use `npm run check` before handing off TypeScript changes.

## Formatting and documentation

[EditorConfig](../.editorconfig) sets UTF-8, LF and two-space indentation. Markdown
preserves trailing spaces for hard line breaks. Use Prettier on the files you intend to
format. Check the diff before including edits to older files.

```sh
npm run format:check -- test/docs.test.ts
npm run format -- test/docs.test.ts
npm run docs:check
```

The documentation test checks local Markdown links and images, heading fragments and
npm script names against the repository. It skips remote URLs and design research.
It also runs as part of `npm test`. It never executes commands quoted in a guide.

## Pull request checks

[CI](../.github/workflows/ci.yml) runs `npm run check` on every pull request.
[Browser tests](../.github/workflows/browser.yml) run on changes to the web app, E2E tests,
server, shared code, npm dependencies and relevant configuration. Failed runs retain
Playwright traces and screenshots for five days.
[Apple tests](../.github/workflows/apple.yml) run A1Kit on macOS against an in-memory
server for changes to Apple code, the API contract, the server or shared code.
Both client workflows skip Markdown-only edits. For SwiftUI screens, also follow the
[Apple build and UI rules](../ios/CLAUDE.md).

[Dependabot](../.github/dependabot.yml) checks npm packages and GitHub Actions weekly.
It groups minor and patch updates per ecosystem and proposes major updates separately.
Use the [PR template](../.github/pull_request_template.md) to record what changed and
what you verified.

## When a check fails

- **Lint and unused code.** Run `npm run lint` for per-file rule counts above the baseline.
  `npm run dead-code` shows all Knip findings, including known ones. Fix new findings.
  After removing existing findings, use `npm run lint -- --update` or
  `A1_UPDATE_KNIP=1 node --test test/architecture.test.ts` as appropriate. Review the diff for reductions only.
- **API contract.** [The contract test](../test/api-contract.test.ts) reads Swift endpoints and events
  and runs scenarios against the server. Check the affected decoders and update `test/contract/scenarios-*.ts`
  when coverage changes. Only for an intentional, compatible shape change, run
  `A1_UPDATE_CONTRACT=1 node --test test/api-contract.test.ts` and review `test/contract/api-contract.json`.
- **MCP coverage.** A new top-level API resource or kind of exported data needs an entry in
  [the parity test](../test/agent-parity.test.ts). Test the corresponding tools and access scopes.

For deeper analysis, `npm run measure` reports line and branch counts. `npm run mutation` runs
Stryker on selected web and server modules and can take several minutes.

## Browser UI tests

```sh
npx playwright install chromium      # once per Playwright browser version
npm run test:ui                      # full suite
npm run test:ui -- e2e/tasks.spec.ts # one spec
```

Playwright builds the web client with store invariant checks and starts a disposable server
on port 4399. Set `A1_UI_PORT` to a free port if it is busy. Failure traces and screenshots go to
`test-results/`. Running the suite replaces `dist/`, so avoid a simultaneous build in the same checkout.

To test a deployed change, `A1_UI_BASE_URL=https://a1-dev.cientocincostudio.com npm run test:ui`
targets the shared dev host. This creates and deletes labeled accounts (`samwise_ui_<date>_<random>`).
Repeated runs can hit the sign-up limit of 50 per 15 minutes per IP.
[The Playwright config](../playwright.config.ts) restricts remote runs to that host.

## Test the administration panel locally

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

Use the existing Card and Badge wrappers in `web/src/components/ui/`. The sidebar lives in
`web/src/components/Sidebar.tsx`. Use `buttonVariants()` to apply button styles to another
UI SDK trigger, such as `<DialogClose className={buttonVariants({ variant: "outline" })}>`.

UI SDK is in **beta** (`0.1.0-beta.x`), so its APIs may still change.
