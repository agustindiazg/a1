<img src="assets/icon.svg" width="64" height="64" alt="">

# A1 Todo

**Your agents' to-do list. And yours.** A1 is an open source, real-time task list for the web,
iPhone, iPad and Mac. Share a project with a link, check off a task on your phone and everyone
sees it live. Connect Claude, Cursor, Codex or ChatGPT over MCP and they read and write the same
projects your team uses.

[Try it](https://a1.cientocincostudio.com) (no sign-up: choose **Try A1** to start as a guest) ·
[Run your own](#run-your-own-server) · [Contribute](CONTRIBUTING.md)

<img src="web/public/og-image.png" width="720" alt="A1 Todo: the MCP command and a task list shared by a person and two AI agents">

## Why A1

- **People and agents in one list.** Each task shows who added it, and which agent when one did,
  so you can follow what your agents are doing from your phone.
- **Live everywhere.** Changes reach every device right away over Server-Sent Events, and
  the apps keep working offline.
- **You decide what an agent can touch.** Each connection can be limited to some projects, made
  read-only, or set to expire, and you can disconnect it from Settings.
- **Small and hackable.** A Node server with SQLite and no runtime dependencies, a React PWA and
  native SwiftUI apps, all in this repository under the MIT license.

## Connect an AI assistant

In the app, open **Settings › AI assistants** to copy your MCP URL. For Claude Code:

```sh
claude mcp add --transport http a1-todo https://a1.cientocincostudio.com/mcp
```

A1 opens so you can approve access and pick projects. In Claude, Cursor, Codex or ChatGPT, add the
same URL as a custom remote MCP connector. There is also a read-only URL, `/mcp/readonly`. On your
own server, use its address instead.

## Run your own server

```sh
docker build -t a1-todo .
docker run -p 127.0.0.1:3000:3000 -v a1data:/data a1-todo
```

Then open http://localhost:3000. Put it behind HTTPS before you share it: the PWA, push
notifications and OAuth need a secure origin. [Deployment](deploy/README.md) covers settings,
backups and the setup that runs a1.cientocincostudio.com.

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

A1 is released under the [MIT License](LICENSE). Third-party assets retain their own licenses.

- The landing page’s [Bariloche photo](web/public/landing/bariloche.jpg) is by
  [Delfina Iacub](https://unsplash.com/photos/green-trees-near-lake-and-mountain-under-blue-sky-during-daytime-zsgJdHDP4IE),
  used under the [Unsplash License](https://unsplash.com/license).
- The landing page’s fonts have license notices in [web/public/landing](web/public/landing).
