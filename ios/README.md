# A1 for Apple platforms (iOS, iPadOS & macOS)

A native multiplatform SwiftUI app that uses the same server as the web app: same API, same session cookie, and the same live sync over Server-Sent Events. Requires iOS 26 / iPadOS 26 / macOS 26 or later (Liquid Glass). The screens and menus follow the web app's mobile layout: tabs for Listas, Hoy, Perfil and Buscar (navigation only), "Nueva tarea" as the "+" action in the top bar, "Nueva lista" at the end of "Mis listas", settings under Perfil, and the same ⋯ project menu and task menu.

A project opens as a mural of its next tasks, images, notes and links, or as one kind of them (see [a project's page](../docs/features.md#a-projects-page)).

On iPhone and iPad, Próximos and every project's tasks can also be shown as a calendar (the toolbar's Lista / Calendario button, saved per device): a week strip that opens into the month when pulled down, the selected day's tasks, and the undated tasks, which a swipe right schedules on that day (`PlanCalendarView`). The Mac keeps the list.

**Sesión** (power users, apart from the lists): "Empezar sesión…" in the ⋯ of a project or view, in Hoy/Todas/Asignadas's sort menu, ⇧⌘E, or the "Empezar sesión" shortcut. You pick tasks (the order you tap them is the order you'll do them), give each a time and an optional break, and start. When a task's time is up, a notification asks with **Completar · +10 min · Saltar**, and those buttons work without opening the app (Completar marks the real task done and starts the next one). Saltar sends a task to the end; when it comes up again the session asks whether to do it now, take it out, or end. One session at a time, on this device only (UserDefaults, local notifications, no server and no MCP tools by design). While it runs, a line above the tab bar (floating on iPad and Mac) shows the task and its clock. A task completed or deleted elsewhere leaves the session. The rules are in A1Kit `TaskSession` (tested), the app side in `SessionController.swift` and `SessionViews.swift`.

On iPad (regular width) and macOS the same screens are arranged like Reminders: a sidebar with Buscar, Hoy, Próximos, Asignadas, every project and the profile, and the selected one beside it (`SplitRootView`). Narrow iPad windows (Split View, Slide Over, small Stage Manager windows) switch to the iPhone tab layout and keep the same screen open. Sheets open as centered forms, projects and tasks have right-click menus (plus a hover `⋯` button on macOS), and keyboard shortcuts are in the menu bar: ⌘N new task, ⇧⌘N new project, ⌘F search, ⌘1 Hoy, ⌘2 Próximos, ⌘3 Asignadas a mí, ⌘, profile/settings, ⌘R refresh (macOS).

```
ios/
  project.yml      XcodeGen spec (the .xcodeproj is generated, not committed)
  A1Kit/           Swift package with no UI: models, API client, SSE stream, AppStore. Builds on macOS too
  A1/Sources/      SwiftUI screens
  A1/Resources/    Asset catalog (app icon, accent color)
```

## Run it

Start at the repository root. The subshell keeps the server command in that directory.

```sh
brew install xcodegen
(cd ios && xcodegen && open A1.xcodeproj)
npm run dev:server
```

Pick "My Mac" or an iPhone/iPad simulator and run. Debug builds use `http://localhost:3000`. Release builds use production (`A1_SERVER_URL` in `project.yml`).
For screen changes, follow the [Apple UI and build rules](CLAUDE.md) from the `ios/` directory.

## TestFlight

Releases go out by hand, not on every deploy: in GitHub, **Actions › TestFlight › Run workflow** on `main` runs the A1Kit tests and then `scripts/testflight.sh` on a macOS runner. The script archives a Release build pointed at production, signs it and uploads it to App Store Connect (`ios/scripts/testflight.sh macos` builds and uploads the macOS app).

The repo is public, so the Apple team, bundle id and production host are not in it. They live in `Config/Local.xcconfig`, which is git-ignored: copy `Config/Local.xcconfig.example` and fill it in. On CI the workflow writes that file from repository secrets and signs in with an App Store Connect API key (see the workflow header). Locally the script uses the account signed in to Xcode. Without the file, builds use placeholder values, which is enough for the simulator.

The build number is the commit count, so each upload needs a new commit. Commits that only touch `ios/` don't redeploy the server.

## Tests

Run A1Kit tests from the repository root. If `xcode-select` points at the Command Line Tools,
set `export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer` in the terminal running Swift.

```sh
swift test --package-path ios/A1Kit
```

To include live tests, use two terminals at the repository root. Stop the server with Ctrl+C afterwards.

```sh
# Terminal 1
BIND_HOST=127.0.0.1 PORT=3917 DATABASE_PATH=:memory: npm start

# Terminal 2
A1_TEST_SERVER=http://127.0.0.1:3917 swift test --package-path ios/A1Kit
```

The images tests need a server with image storage. `npm run dev:images` is one that keeps everything in memory, without Cloudflare. It also works for trying images by hand:

```sh
PORT=3917 npm run dev:images
A1_TEST_IMAGES=http://localhost:3917 swift test --package-path ios/A1Kit
```

End-to-end UI tests (`A1UITests`) drive the real app in a simulator against the dev server on `:3000`. Run them on an iPhone and on an iPad simulator: each layout has its own tests and skips the other's. They cover the calendar view (week, month, scheduling an undated task, adding to a day, swiping between days, and the device's calendar events by hour or in their own section), notes (a checkbox line typed in a note becomes a task in "My tasks"), the guest flow (projects home, "+" new task, tap to complete, the task and project menus, delete and undo, project settings, share and invite link, Today, Search), the Perfil tab and settings, search from the top bar, the iPad sidebar (projects, new task, task menu, Hoy, search, profile, rotation), and a task written from "another device" over HTTP showing up live in the app:

```sh
cd ios
# TEST_RUNNER_SHOTS is optional: it also saves the screenshots to that folder.
TEST_RUNNER_SHOTS=/tmp/a1-shots xcodebuild test -project A1.xcodeproj -scheme A1 \
  -destination 'platform=iOS Simulator,name=iPhone 18 Pro' \
  -destination 'platform=iOS Simulator,name=iPad Pro 13-inch (M5)'
```

To keep the simulator you use day to day signed in and your local data untouched, run them on another simulator against a throwaway server: start `PORT=3917 DATABASE_PATH=:memory: npm start` from the repo root and add `A1_SERVER_URL=http://localhost:3917` plus `TEST_RUNNER_A1_TEST_SERVER=http://localhost:3917` to the command.

The `A1Kit` live tests sign in two "devices" as the same user, each with its own cookie jar. They check that adding, completing, editing, deleting, undoing and creating projects on one device all reach the other one live.

## How it fits the server

- **Auth:** `POST /api/login`, `/api/signup` and `/api/guest` set the `sid` cookie. URLSession stores it, HttpOnly included, and sends it on every request, `/api/events` too. A `401` from any request returns the app to the sign-in screen.
- **Live sync:** `AppStore` keeps `/api/events` open. Each time it connects, it loads `/api/state` first, the same as the web client. iOS suspends sockets in the background, so the stream closes when the app goes to the background and reconnects, with a fresh snapshot, when it comes back.
- **Writes** are optimistic and roll back on error. A new task gets a negative temporary id plus a `clientOpId`, so retries are idempotent and the SSE echo doesn't create duplicates.
- **Wire types** in `A1Kit/Sources/A1Kit/Models.swift` mirror `shared/types.ts`. Change both together.
- **Share extension** (`A1Share`, iPhone and iPad): "A1" in any app's share sheet saves a link or a picture privately or in a project, without opening the app. The app leaves the session cookie and its project list in a keychain group both targets share (`$(AppIdentifierPrefix)<bundle id>.shared`, A1Kit `ShareBridge`), and clears it on sign-out. A link saved offline waits there, and the app sends it the next time it becomes active. A picture isn't queued: the sheet offers **Reintentar**. The extension's bundle id is `<A1_BUNDLE_ID>.share`; automatic signing registers it on the first archive.

- **Images** (A1Kit `Images.swift`, `ImageFiles.swift`): `PreparedImage` scales a picture down without decoding it whole (an extension has little memory), and the bytes go straight to storage with a signed URL. Requests to storage use a session of their own, so the `sid` cookie only ever goes to A1. Downloaded pictures are kept in Caches until the image is gone from the list or you sign out.
- **Canvas** (A1Kit `ImageBoard.swift`; `ImagesStageView`, `ImageCanvasModel`, `ImageCanvasView` and `ImageCanvasInput` in the app): `nav.canvas` opens it over the app, a full-screen cover on iPhone and iPad and in place of the split view on the Mac. SwiftUI draws the board, and a view on top with nothing in it takes the input: a `UIScrollView` on iPhone and iPad, for the system's scrolling and pinch, and an `NSView` on the Mac. Both only tell the model. Pictures far from the screen are let go, as a board can have hundreds. Opening, zooming and undo follow the same rules as the web's `image-board.ts`: change both together.
- **Calendario** (Ajustes › Calendario, iPhone and iPad): the device's calendars (EventKit: Google, iCloud or any account added in iOS) in Próximos' calendar view, read-only. By default the day merges events and timed tasks by hour, with the untimed tasks below; "Agenda aparte" puts the events in a section of their own above the tasks. Hoy shows today's events too: mixed by hour when sorted by Hora (and the layout is by hour), otherwise in an "Agenda" section above the tasks, so a manual order isn't broken. Not in a project's calendar (a project doesn't live on a day). Opt-in: the permission is only asked when it's turned on. Everything stays on the device (choices in UserDefaults, events in EventKit), so there's no server API and nothing for the MCP tools: agents read the calendar through their own Google Calendar connector. The day's layout is A1Kit `AgendaDay`; UI tests use made-up events (`-uiTestAgenda`).

- **Abrir con agente** (✨ in a project's or view's top bar, their menus elsewhere, ⇧⌘K on the Mac): opens a new chat in Claude, ChatGPT or Codex (Mac only) with a prompt that names the project(s) by id and says which A1 MCP tools load them (`get_tasks`, `list_notes`, `get_note`), plus whatever the person typed. The agent reads the data itself through its own A1 connector, so nothing is pasted in. Claude opens `claude://claude.ai/new?q=` on the Mac, `https://claude.ai/new?q=` otherwise. ChatGPT opens `https://chatgpt.com/?q=` and Codex opens `codex://threads/new?prompt=`. Each agent shows whether it's connected (from the OAuth apps in Asistentes de IA). The prompt and links live in A1Kit `AgentHandoff`.

## Not done yet

- Native push (APNs). The server only sends Web Push (VAPID) today. It needs a device-token table, a registration endpoint and an APNs sender (`node:http2` + ES256 JWT, still dependency-free).
- Profile photo, devices, notifications, API tokens and data export. For now those are done on the web.
- Offline outbox: writes made without a connection fail and roll back instead of being queued.
- English UI strings. The UI is only in Spanish for now.
