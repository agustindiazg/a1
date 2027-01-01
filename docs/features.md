# A1 product and API notes

## Landing page and sign-in

- Signed-out visitors at `/` in a browser tab see the public landing page (`web/src/components/LandingPage.tsx`). The four interactive examples use local state only. They illustrate task assignment, project notes and links, linked checkboxes and subtask completion. Only the “Try A1” button starts a guest session.
- `/login` and `/signup` open the sign-in and sign-up forms. The installed app, invite links and every other signed-out path go straight to the form, so a deep link still signs in first. `signedOutScreenFor` in `web/src/lib/view-route.ts` decides which screen shows.
- Signed-in users at `/` go straight to the app, as before. Link previews use the Open Graph tags in `web/index.html` and `web/public/og-image.png`.
- `/privacy.html` and `/support.html` are static pages in `web/public/` (English and Spanish), linked from the landing footer. The App Store listing points to them. The Apple privacy manifests (`ios/A1/Resources/PrivacyInfo.xcprivacy`, `ios/A1Share/PrivacyInfo.xcprivacy`) must stay in step with the privacy page.

## Guest accounts

- `POST /api/guest` creates a normal user with `is_guest = 1` and no password (`password_hash = ""`), so password login always fails for it. The session cookie is the only way in (30 days).
- The `guest_` username prefix (and `guest.` / `guest-`) is reserved: sign-up and renames reject it.
- Guests start without projects. Signing up creates an empty "My tasks".
- Guests can share projects and be invited like anyone else.
- Signing out of a guest account asks for confirmation, because the account can't be signed into again. Its first option is "Save account".
- **Saving a guest account** (`POST /api/me/upgrade`, Settings › Account) sets a username, password and optional email on the same user row and clears `is_guest`, so its projects, tasks and shares stay.

## Project settings

"Project settings" (the button at the end of a project's header, or the project's menu in the sidebar) has two groups, then the actions for the whole project: copy as Markdown, leave and delete. **For everyone:** name, one emoji icon and a color (both stored apart from the name), a gradient cover for the top of its page, and who can invite (the owner picks "Any member" or "Only me"; switching to "Only me" replaces the invite link so old copies stop working). **Just for me:** how completed tasks show, mute, archive, push. The server uses `can` and `requireCan` to check each action against the project role, invite policy and token restrictions. Settings › Preferences also has "Open on start" (last project, Today, Upcoming or Assigned to me).

## A project's page

A project with more than one kind of thing opens as a mural (web: `web/src/components/ProjectMural.tsx`; Apple apps: `ios/A1/Sources/ProjectMuralViews.swift`): a card with the next three tasks (by date, then in the list's order), then its images, notes and links together, newest first. The buttons above it show everything or one kind; **Tareas** is the full list, with its order, filters and dragging. Each project opens in the view it was left in on that device (`projectView:<id>` in local storage, `a1.projectView.<id>` in the Apple apps' defaults). Finding a task from the search, or filtering by a person, shows the list without changing that. A project with only tasks is just the list, with **Sumar también** below. A note's paper color comes from its id and the color of a link without a preview from its site (`web/src/lib/project-mural.ts` and `ios/A1Kit/Sources/A1Kit/ProjectMural.swift`, which must agree), so nothing is stored. On iPhone and iPad, **Tareas** can also be shown as a calendar. Custom views still show a section per kind.

## Accounts and settings

`/settings` has Profile (photo, display name, username), Account (email, password), Devices (signed-in sessions), Notifications, API tokens, Preferences (theme, density, language, default completed-tasks mode) and a Danger zone: export your data as JSON, or delete the account (shared projects you own pass to their longest-standing member; the confirmation shows exactly what will happen). Guests inactive for 30 days are deleted automatically.

- **Usernames can change any time** (if free). Everything references users by id, so nothing needs migrating; always key on `id`, never on `username`. Inviting from search sends the user id for the same reason.
- **Profile changes are live:** a `user` SSE event reaches everyone who shares a project with that person; a `me` event reaches their own devices. Email is private and never sent to anyone else.
- **Photos** are cropped and resized in the browser (256×256 WebP) and stored in SQLite. The server checks the type by magic bytes and the size while streaming, and serves a photo only to its owner and people who share a project with them.
- **Changing the password** signs out every other session (live). API tokens keep working; account endpoints reject API tokens.
- **Rate limits** are per IP and per account. Set `TRUST_PROXY` (see [deployment settings](../deploy/README.md#running-the-docker-image)) only when running behind such a proxy; otherwise forwarding headers are ignored so they can't be used to dodge limits.

## Data model

Users belong to projects through `project_members`, including the "My tasks" project created at sign-up.
Projects have an owner. Tasks belong to a project and record who created and completed them. When an API token or MCP connection creates or completes a task, its name is kept too (`createdVia`, `completedVia`), so the task reads "Done by Claude" even though the agent acts as you. Reopening a task clears `completedVia`, and the web app shows a toast when an agent completes one of your tasks.
Notes and links can also be private. See [the SQLite schema and migrations](../server/db.ts)
and [the shared API types](../shared/types.ts) for the full model.

## Notes

Tasks have no description: a task is something you complete, and its context lives in a note, with the task as one of the note's checkbox lines ("Create note" on any task makes one). `notes` are Markdown pages that live in a project (every member reads and edits them) or in no project (private to their owner). The Markdown body is the only source of truth, so what an agent writes over the API is exactly what people see.

- **Writes:** replace the whole body (needs `baseRevision`; a stale one gets `409` with the current note), apply `edits` (`oldText` → `newText`, each matching exactly once), or `append` (optionally under a heading). Every write bumps `revision`.
- **History:** `note_revisions` keeps one entry per editing session and author (an agent's changes are always their own entry), so any change can be reverted.
- **Search:** SQLite FTS5 (`notes_fts`) over titles and bodies, accents ignored.
- **Live:** `note` events carry metadata only; clients refetch the body when `revision` moves. Deleted notes can be restored for 24 hours.
- API tokens need the `notes:write` scope to write. Tokens limited to some projects never see private notes.
- **Comments:** Markdown kept beside a note instead of in its text (a payload, a log, an aside), anchored to one line by a hidden id at its end (`## Deploy ^c12`; on a heading it stands for the section). The body decides the anchor: one comment per line, none on checkbox or 🔗 lines, and saving drops ids that aren't the note's comments. Removing the line, or joining it into the one above, leaves the comment loose, not deleted (it never moves to another line); undo, or reverting the note, anchors it again. Comments follow their note, aren't part of its revisions, and go to the trash for 24 hours. On the web each commented line has a pin in its right margin (left on a phone): its author's initials or photo, in your tint or a colour of theirs. Pins on consecutive lines zigzag so they don't touch; from three on they fold into one capsule with their authors' faces and how many, which opens back into its pins while the pointer is over it (a click or tap opens the first comment). Hovering a pin previews the comment; clicking it opens a card beside it to read, edit, copy, take off its line or delete it, and the line stands out while it's open. The card of a comment on consecutive lines steps to its neighbours (‹ ›). Lines without one show nothing until comment mode. "Comment a line" (the header's 💬+, C when not typing, or the panel's, which is the way in on a phone) turns it on: the text is read-only, the pointer is a pin with +, a dashed pin shows where the line's would go, and clicking (tapping) a line, or Enter on the cursor's line (arrows pick it), opens a card to write it beside a new pin. A commented line opens its card instead. While a comment is written only its line stands out; an empty one moves to the next line clicked, one with text asks to be saved or cancelled first. A bar at the bottom says what to do or what just happened; Esc closes a card, then a panel over the text, then the mode (as do Done and C). The comments panel lists them all, opened from the header, and is where loose ones live; its "Write a comment" writes one for the cursor's line, or without a line. The comments and links panels can be open together, one above the other (one at a time on a phone). The Apple apps still show a 💬 in the left margin (its comment opens in the panel), with the same comment mode: "Comentar una línea" (a toolbar 💬+ on iPad and Mac, ⋯ or the comments sheet on iPhone) turns comment mode on, each line that can take a comment shows a 💬+ in its margin (on hover on the Mac, with a 💬 pointer), and tapping (clicking) one opens a popover right under the line; a bar at the bottom says what to do, with "Listo" (Esc on the Mac) to go back to editing. The panel has "Escribir comentario", and on iPad and Mac both panels can be open in the inspector. ⌥⌘M comments the cursor's line. Adding one needs a connection. REST under `/api/notes/:id/comments`; a `note-comments-changed` event (no text) tells open clients to refetch. Agents use `list_note_comments`, `add_note_comment` (anchored to a heading or a line), `update_note_comment`, `delete_note_comment` and `restore_note_comment`; `get_note` lists where each is.
- **Web editor:** CodeMirror 6 over the Markdown itself, with a live preview (markup hidden off the line you're on, clickable checkboxes). Task, link and comment ids stay out of the text as markers on their lines and are written back on save. It saves as you type; when the note changed elsewhere it merges line by line (`shared/text-merge.ts`) instead of overwriting. Loaded on first use, so it doesn't weigh on the rest of the app.

## Links

Use **Links** or **New link** in the desktop command palette, or **A1** in any iOS app's share sheet. Save a URL privately or choose a project; a project's **Add** menu saves directly into it. Private links are visible only to you. Project links are visible to members, and project editors can move or delete them. Deleted links stay in the trash for 24 hours. The host is the default title.

- **In notes:** a `- 🔗 [Title](https://…)` line (or `- 🔗 https://…`) is a saved link, the way a checkbox line is a task. Saving the note saves the link in the note's place and writes its id back (`^l45`); editing the line changes the link, removing it trashes the link, and changing the link in Links rewrites the line. Ordinary Markdown links stay plain text.
- **Pinned to a note:** a note's reference links can also be pinned to it without a line in its text (`POST /api/links` with `noteId`, or `save_links` with `noteId`). They're saved in the note's place, need the right to edit the note, and go to the trash, come back and move along with it. Writing a 🔗 line with a pinned URL turns that link into the line.
- **Previews:** when image storage is set up, the server opens each saved address in the background, takes the picture the page offers (its Open Graph or Twitter image, or the file itself when the link is to a picture) and keeps a copy in R2, so opening A1 doesn't tell those sites who is looking. The picture shows on the link's card in a project's mural; a site that offers none, or blocks us, keeps its initial. Each project has its own, and so do each person's private links (`link_previews`); they count for the project's owner, or whose link it is. Links saved earlier get theirs too. `server/link-previews.ts` does the work and `server/public-fetch.ts` the requests: only public internet addresses, checked at connection time and on each redirect, without saying who saved the link. Limits: one address at a time per account, 15 seconds for each, 1 MB of a page, 2 MB and 25 megapixels per picture, 100 MB per account (10 MB for guests) and 1 GB for all, which counts in the images' total. A site that's down is tried again after an hour and a day; without room, every day. `GET /api/links/:id/preview` checks access and redirects like an image's file. [`LINK_PREVIEWS=0`](../deploy/README.md#running-the-docker-image) turns it off.
- **Links panel:** the 🔗 button in a note's header shows its links beside the text (web: a bottom drawer on phones; Apple apps: the trailing inspector on iPad and Mac, a sheet on iPhone): a field to paste one (pinned to the note), its saved links, and the other addresses written in its text (`parseTextUrls` in `shared/note-lines.ts`, ported to A1Kit `NoteLines.parseTextURLs`). On desktop, iPad and Mac it remembers whether it was open.
- **Agents:** MCP tools `list_links`, `save_links`, `update_link`, `delete_link`, `restore_link`; the server's instructions tell agents to save URLs there, never as task titles. API tokens read links with `read` and change them with `notes:write`.
- **Agent parity:** `test/agent-parity.test.ts` fails when an API resource or a kind of user data has no MCP tools and no stated reason to be app-only, so a new feature can't ship invisible to agents again.

## Images

Pictures saved privately or in a project, with an optional caption and the page they came from. They follow the same rules as links: private ones are only yours, project ones are visible to members, project editors can caption, move or delete them, and deleted ones stay in the trash for 24 hours. The web and the iPhone, iPad and Mac apps have them.

- **Storage:** the bytes live in a private Cloudflare R2 bucket, not in SQLite or its backups ([setup](../deploy/README.md#image-storage)). The app reserves an image (`POST /api/images`), uploads it straight to R2 with a signed URL that lasts 10 minutes, then calls `/complete`. The server reads back the size and first bytes, and only then shows the image to others. `GET /api/images/:id/file` checks access and redirects to a signed URL that works for up to an hour. Along with it goes a thumbnail (a JPEG of about 800 px, at `/thumbnail`), which grids and murals show; a small picture, or one saved before thumbnails, stands in for its own.
- **Adding:** on iPhone and iPad, share a picture from any app to A1 (it takes images as well as links), or use **Nueva imagen** (Fotos, a file or the clipboard), also on the Mac and under **Imagen** in the **+**. With a picture copied, the **+** on iPhone and iPad offers to paste it. On the web, choose a file, drop it or paste it in **Imágenes** (on a phone, with **Pegar imagen**). The app scales the picture down to about 2000 px, saves it as JPEG and leaves out its metadata, location included. Without a connection it isn't queued: the form stays open to try again.
- **Where:** **Imágenes** (a grid, filtered by project; on the web, **−** and **+** change its size), a project's mural and its **Imágenes** view, and a strip in custom views. **Ver todas** opens the strip into a grid. A picture opens full screen (a large sheet on the Mac), where you go through the ones you were looking at: swipe, or use the arrow keys or buttons on larger screens. **Detalles** opens over the picture to change its note, move it or delete it. On the Apple apps you can also zoom in (pinch or double tap), and pull down to close on iPhone and iPad. The Apple apps also have **Imágenes recientes** on Inicio, and it can be one of the two tabs you choose for the dock.
- **Canvas:** in a project's **Imágenes**, the **Canvas** button (floating over the images in the apps and on a phone) opens a board where images stay where they're put, shared by the project's members. Your private images have one of their own. It takes the whole screen (the whole window on the Mac), without the app's menus: a button closes it, or Escape, and **Grilla | Canvas** changes between the board and the same images as a grid. The web and the Apple apps have it. In **Imágenes**, with everything you can see, the button opens the Canvas of what it's filtered by, or asks which one. On a phone or iPad, one finger moves around, two zoom, holding an image picks it up and a tap opens it. With a mouse, drag images, drag from an empty place to select several and double-click to open; the wheel or trackpad moves around, and a pinch, or the wheel with ⌘ (Ctrl too on the web), zooms. The arrow keys move what's selected. New images go to the first free place; **Ordenar** lines everything up, for everyone. Undo only takes back your own changes, and leaves alone what someone moved since. It always opens on the board. Its **+** saves a new image there, as do pasting and dropping one on the web, and the board goes to where it landed. All images are the same width there; only their place is saved (`board_x`, `board_y`, `board_z`).
- **Limits:** JPEG, PNG or WebP up to 4 MB, 500 MB per person (50 MB for guests) and 9 GB in total, thumbnails included. Images in the trash count until they're purged.
- **Cleanup:** a database trigger queues the bytes of every image that's gone for good, including those of deleted projects and accounts. An hourly job deletes them from R2.
- **Agents:** `list_images`, `view_image` (returns the picture itself), `update_image`, `arrange_images` (moves or lines up images on the Canvas), `delete_image` and `restore_image`. Agents can't add images.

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

- Writes are plain JSON `fetch` calls. The web client updates optimistically, queues supported writes in IndexedDB during network outages and reconciles them on reconnect. A server rejection can roll back a local change.
- Each device keeps a **Server-Sent Events** stream open at `/api/events`. After every write, the server pushes the changed task or project to all members of that project. Event payloads are typed in `shared/types.ts`.
- Each time the stream connects or reconnects (and when a backgrounded mobile tab becomes visible again), the client loads a full snapshot from `/api/state`, so a device that was offline never misses changes.
- When someone else completes a task on a shared project, the row is highlighted briefly and a toast shows who did it.

## Account limitations

**Forgot password:** "Forgot your password?" on the sign-in form (`/forgot-password`) asks for a link by
username or email. `POST /api/password-reset` answers the same whether or not an account matched, and
mails saved accounts that have an email a one-hour, single-use link to `/reset-password?token=…`.
`POST /api/password-reset/confirm` sets the new password and signs out every session (API tokens keep
working, as with a password change). Sending needs `RESEND_API_KEY` and `MAIL_FROM` (see
[deploy/README.md](../deploy/README.md#running-the-docker-image)); without them the request answers 503 and
the form says email reset isn't set up. `GET /api/password-reset` answers `{ enabled }`, and the web and
Apple sign-in screens only show "Forgot your password?" when it is true, so the feature stays out of sight
until email is configured. `MAIL_OUTBOX=<file>` writes mails to a file instead, for local
development. Email addresses are not verified yet. Guests can save their account with a
new username, but cannot merge it into an existing account. Some web UI strings are still English-only.
