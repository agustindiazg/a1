<img src="assets/icon.svg" width="64" height="64" alt="">

# A1 Todo

A1 is a collaborative task manager for the web, iPhone, iPad and Mac. Share a project,
check off a task on your phone and everyone sees the update live. Markdown notes can
contain real tasks and saved links. AI assistants can work with the same data through MCP.

## Run locally

Use Node.js 22.18 or later. [CI](.github/workflows/ci.yml) uses 22.23, also selected by `nvm use`.

```sh
npm ci
npm run doctor
npm run dev
```

Open the **A1 web** URL printed at startup and choose **Try it as a guest**.
The main checkout prefers ports 5173 and 3000. [Linked worktrees](docs/development.md#parallel-development)
use their own ports and browser sessions. To try live sync, open a private
window, sign in as another user and share a project between the two accounts.

By default SQLite persists data in `data/todo.db`. For a disposable session, run
`DATABASE_PATH=:memory: npm run dev`. Restarting the server clears that session.

## Working on the code

Start with [AGENTS.md](AGENTS.md) for the code map, conventions and focused tests.
[Development and testing](docs/development.md) covers browser tests, API contracts,
lint baselines, formatting, local administration and [pull request checks](docs/development.md#pull-request-checks).

```sh
npm run test:changed        # focused Node tests for this branch and local edits
npm run check               # type checking, Node tests and production web build
npm run build && npm start  # serve the built app and API together on port 3000
```

| Directory | What lives there |
| --- | --- |
| [server/](server/) | HTTP API, SQLite migrations, live events, OAuth and MCP. Uses Node built-ins only. |
| [shared/](shared/) | TypeScript wire types and logic shared by the server and web client |
| [web/](web/) | Installable React PWA built with Vite, Tailwind CSS and UI SDK |
| [ios/](ios/) | SwiftUI app, A1Kit, widgets and share extension |
| [test/](test/) and [e2e/](e2e/) | Node tests and Playwright browser specs |
| [scripts/](scripts/) | Lint, code metrics and mutation testing |
| [deploy/](deploy/) | Docker Compose, Caddy, backups and deployment instructions |

## Guides

- [Product behavior and API notes](docs/features.md) cover accounts, permissions, notes, links, tags and live sync.
- [Apple setup and tests](ios/README.md) cover XcodeGen, SwiftPM, simulators and TestFlight.
- [Deployment](deploy/README.md) covers production, the shared dev environment and [Docker settings](deploy/README.md#running-the-docker-image).

## Contributing and security

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before you start.
Please report security problems privately as [SECURITY.md](SECURITY.md) describes.

## License

A1 is released under the [MIT License](LICENSE).
