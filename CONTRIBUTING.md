# Contributing to A1

Thanks for helping. Issues and pull requests are welcome, in English or Spanish.

## Before you start

- For a bug, open an issue with the steps to reproduce it, what you expected and what happened.
  Include the client (web, iPhone, iPad or Mac) and its version.
- For a new feature or a larger change, open an issue first so we can agree on the approach.
- Security problems are different: please follow [SECURITY.md](SECURITY.md) and do not open a public issue.

## Making a change

1. Read [AGENTS.md](AGENTS.md) for the code map, conventions and the focused tests for each area.
   For the Apple apps, also read [ios/README.md](ios/README.md) and [ios/CLAUDE.md](ios/CLAUDE.md).
2. Set up a local copy as the [README](README.md#run-locally) describes. `DATABASE_PATH=:memory: npm run dev`
   gives you a disposable server.
3. Add or update a test for the behavior you change, then run `npm run test:changed` and `npm run check`.
   [Development and testing](docs/development.md) covers browser tests, API contracts and lint baselines.
4. Add user-facing strings in both English and Spanish in `web/src/lib/i18n.ts`.
5. Open a pull request and fill in the template. The [pull request checks](docs/development.md#pull-request-checks)
   run automatically.

Keep pull requests focused on one change, and keep local data, credentials and generated files out of commits.
