# Development and testing

Start with the [local setup](../README.md#run-locally) and [code and test map](../AGENTS.md).
Run commands from the repository root.

## Choosing a check

| Command | Coverage |
| --- | --- |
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

### When a check fails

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
