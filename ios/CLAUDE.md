# A1 Apple app: rules

One SwiftUI codebase builds for iPhone, iPad and Mac. Most bugs so far came from screens written and checked on
iPhone only: SwiftUI lays out the same code differently on the Mac. These rules come from those fixes.

## Every change to a screen

- Build **both** platforms before calling it done:
  ```sh
  export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
  xcodebuild build -project A1.xcodeproj -scheme A1 -destination 'platform=macOS' CODE_SIGNING_ALLOWED=NO
  xcodebuild build -project A1.xcodeproj -scheme A1 -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO
  ```
- Look at the screen on the Mac, not only on an iPhone simulator. If you can't run it, say so; don't assume it looks
  like iOS.
- Added or removed a file? Run `xcodegen` (the `.xcodeproj` is generated).
- Prefer the shared helpers below over new `#if os(macOS)` branches. When a Mac branch is needed, keep the iOS path
  unchanged.

## Forms and text fields

- A macOS grouped `Form` shows a `TextField`'s title as a label on the left and right-aligns the input beside it.
  - Field whose title is really a placeholder: `TextField("Título", text: $x, prompt: Text("Título")).a1PlaceholderField()`.
  - Field that keeps its label on the Mac: `prompt: a1Prompt("Nombre", mac: "Cómo te ven los demás")` (a hint on the Mac, the field name on iOS).
- Forms use `.a1FormStyle()` (grouped on the Mac). Lists use `.a1ListStyle()`.
- A save/submit button at the end of a form: `FormSubmitSection` (in `AccountViews.swift`; make it internal before
  reusing it). On the Mac it's a prominent button in the footer, not a row in a card.
- `.listRowBackground(Color.clear)` does not remove the card in a macOS grouped `Form`. For a header with no card
  (avatar, title), use `Section {} header: { … }` on the Mac.

## Sheets

- Every sheet ends with `.a1SheetFrame(minWidth:minHeight:)`. A Mac sheet sizes to its content's ideal size.
- **Never put a bare `List` in a Mac sheet.** It has no ideal height, so the sheet opens empty (only the toolbar).
  Use `Form` on the Mac (`List` + `.a1ListStyle()` on iOS is fine). `AdminUserSheet` shows the pattern.
- `.cancellationAction` / `.confirmationAction` toolbar buttons render as push buttons at the **bottom** of a Mac
  sheet. Their label is `SheetButtonLabel("Cerrar", systemImage: "xmark")`: text on the Mac, icon on iOS. Add
  `.accessibilityLabel` with the same text.
- Collapsible groups: `DisclosureGroup` looks wrong in a Mac form. Use a `Section` whose header is a chevron
  button (see "Más opciones" in `CaptureSheet.swift`).

## Mac pages (detail column)

- Full-page lists (Todas, Notas, Links, Buscar…) use the shared Mac layout in `Components.swift`, not a plain
  `List`: `MacPage(title, count:, accessory:)`, `MacRowGroup` (cards with dividers and hover), `MacAddRow`,
  `MacFilterField`, `MacPageEmpty`. Set `.navigationTitle("")` on the Mac because `MacPage` draws its own title.
- Hover feedback on clickable rows: `MacHoverRow`.
- Covers and headers that should run under the toolbar: measure `safeAreaInsets.top` with `onGeometryChange` and
  offset by it (see `ProjectDetailView`).

## Navigation

- `SplitRootView` swaps between two `NavigationStack`s whose paths hold different types (`profilePath`,
  `detailPath`). Swapping while either path is non-empty crashes (`AnyNavigationPath.Error.comparisonTypeMismatch`).
  Change `nav.selection`, not the shown stack. `selectionChanged(from:to:)` clears the paths, swaps, then restores
  them. Keep any new top-level destination going through it.
- Sidebars: actions (back, profile) are pinned at the bottom, with their title visible. Use
  `.safeAreaInset(edge: .bottom)` on a `List` sidebar and `.tabViewSidebarBottomBar` on a `.sidebarAdaptable`
  `TabView`. Don't use a `Tab` as a button on the Mac, because it shows icon-only in the middle of the list.

- Never animate or crossfade between two window roots that each own the toolbar (the app's
  `NavigationSplitView` and Administración's `TabView` in `AppShell`). The window toolbar ends up broken: the
  title sits next to the traffic lights and the sidebar slides under the title bar. Swap them in one step.

## Lists

- Never grow or shrink a `List` row to show more content (an `if expanded { … }` inside the row, a height or
  `.transition` animation). The list resizes the cell in one jump and the content animates inside it: it slides
  in the middle of a tall empty cell when opening and draws over the rows above when closing. Show the extra
  content as **rows of their own** instead (the list animates inserting and removing rows natively). `TaskRow`
  shows the pattern: its body is the task row plus a `ForEach` of `SubtaskRow`s when open, so call sites don't change.
- Check an animation in slow motion before shipping it: temporarily set its duration to ~3s, take a burst of
  screenshots right after the tap in a UI test, and look at the frames.

## Text editing

- The note editor is `NSTextView` on the Mac (`NoteEditor.swift`). Markdown styling goes through
  `NoteStyle.apply(to:live:active:)`, used by both platforms. On the Mac, hidden syntax is a tiny clear font and the
  bullets/checkboxes are drawn by `NoteNSTextView.draw(_:)`. Change the styling there, not in one platform's view.

## Verifying UI without screen recording

`screencapture` needs a permission agents don't have. A window can render itself:
`view.bitmapImageRepForCachingDisplay(in:)` + `cacheDisplay(in:to:)`, written to
`FileManager.default.temporaryDirectory` (the app is sandboxed:
`~/Library/Containers/<bundle id>/Data/tmp`). Run it against a throwaway server
(`PORT=3917 DATABASE_PATH=:memory: node server/index.ts` from the repo root) and a separate bundle id
(`A1_BUNDLE_ID=com.example.a1snap`) so the real app's data is untouched. Glass sidebars don't render in these
captures. Remove any temporary harness code before committing.
