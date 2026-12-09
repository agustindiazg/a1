// The note editor: CodeMirror 6 over plain Markdown, with a live preview in the style of Bear or
// Obsidian. Markup is styled and its symbols hidden except on the line you're editing; checkboxes
// are clickable. Task and link ids (`^t123`, `^l45`) never appear in the text: they're kept as markers
// attached to their lines and written back on save, so typing can't break the tie between a line and
// its task or saved link.

import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdownKeymap, markdownLanguage } from "@codemirror/lang-markdown";
import { LanguageSupport, syntaxTree } from "@codemirror/language";
import { Annotation, EditorState, MapMode, RangeSet, RangeValue, StateEffect, StateField, type Extension, type Range } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  keymap,
  placeholder as placeholderExt,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { withLineIds, withoutLineIds, type LineId } from "../../../shared/note-lines.ts";

// ---------- task and link ids, kept out of the text ----------

/** Marks a transaction that loaded someone else's text, so it isn't treated as a local edit. */
export const remoteLoad = Annotation.define<boolean>();

class TaskIdMarker extends RangeValue {
  readonly id: LineId;
  constructor(id: LineId) {
    super();
    this.id = id;
  }
  // Sticks to the start of its line: text typed at the very start stays on the same line, and the
  // marker goes away when its line is deleted.
  override startSide = 1;
  override endSide = 1;
  override mapMode = MapMode.TrackDel;
  override eq(other: RangeValue): boolean {
    return other instanceof TaskIdMarker && other.id === this.id;
  }
}

const setTaskIds = StateEffect.define<RangeSet<TaskIdMarker>>();

const taskIdsField = StateField.define<RangeSet<TaskIdMarker>>({
  create: () => RangeSet.empty,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setTaskIds)) return e.value;
    return tr.docChanged ? value.map(tr.changes) : value;
  },
});

function markersFor(state: EditorState, ids: readonly (LineId | null)[]): RangeSet<TaskIdMarker> {
  const ranges: Range<TaskIdMarker>[] = [];
  ids.forEach((id, i) => {
    if (id !== null && i < state.doc.lines) ranges.push(new TaskIdMarker(id).range(state.doc.line(i + 1).from));
  });
  return RangeSet.of(ranges, true);
}

/** An editor state over `body` with only the task-id bookkeeping (for tests, and the base of the editor). */
export function createNoteState(body: string, extensions: Extension[] = []): EditorState {
  const { text, ids } = withoutLineIds(body);
  const state = EditorState.create({ doc: text, extensions: [taskIdsField, ...extensions] });
  return state.update({ effects: setTaskIds.of(markersFor(state, ids)), annotations: remoteLoad.of(true) }).state;
}

/** The note body as stored: the editor's text with task and link ids put back on their lines. */
export function serializeNote(state: EditorState): string {
  const ids: (LineId | null)[] = new Array(state.doc.lines).fill(null);
  state.field(taskIdsField).between(0, state.doc.length, (from, _to, marker) => {
    const line = state.doc.lineAt(from).number - 1;
    if (ids[line] === null) ids[line] = marker.id;
  });
  return withLineIds(state.doc.toString(), ids);
}

/** Replaces the editor's content with `body` (a stored note), changing only what differs. */
export function loadNoteBody(view: EditorView, body: string): void {
  const { text, ids } = withoutLineIds(body);
  const current = view.state.doc.toString();
  let start = 0;
  while (start < current.length && start < text.length && current[start] === text[start]) start++;
  let endCur = current.length;
  let endNew = text.length;
  while (endCur > start && endNew > start && current[endCur - 1] === text[endNew - 1]) {
    endCur--;
    endNew--;
  }
  const changes = current === text ? [] : [{ from: start, to: endCur, insert: text.slice(start, endNew) }];
  const next = view.state.update({ changes }).state;
  view.dispatch({ changes, effects: setTaskIds.of(markersFor(next, ids)), annotations: remoteLoad.of(true) });
}


// ---------- live preview ----------

class CheckboxWidget extends WidgetType {
  readonly checked: boolean;
  constructor(checked: boolean) {
    super();
    this.checked = checked;
  }
  override eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked;
  }
  toDOM(): HTMLElement {
    const box = document.createElement("span");
    box.className = `cm-md-checkbox${this.checked ? " is-checked" : ""}`;
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", String(this.checked));
    box.setAttribute("aria-label", this.checked ? "Completed" : "Not completed");
    return box;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

const hidden = Decoration.replace({});

function activeLines(view: EditorView): Set<number> {
  const lines = new Set<number>();
  if (!view.hasFocus) return lines;
  for (const r of view.state.selection.ranges) {
    const first = view.state.doc.lineAt(r.from).number;
    const last = view.state.doc.lineAt(r.to).number;
    for (let n = first; n <= last; n++) lines.add(n);
  }
  return lines;
}

function buildPreview(view: EditorView): DecorationSet {
  const { state } = view;
  const active = activeLines(view);
  const decos: Range<Decoration>[] = [];
  const isActive = (pos: number) => active.has(state.doc.lineAt(pos).number);
  const lineClass = (pos: number, cls: string) => decos.push(Decoration.line({ class: cls }).range(state.doc.lineAt(pos).from));

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter(node) {
        const name = node.name;
        const heading = /^ATXHeading(\d)$/.exec(name);
        if (heading) {
          lineClass(node.from, `cm-md-h cm-md-h${heading[1]}`);
          return;
        }
        switch (name) {
          case "HeaderMark": {
            // "## " → hidden, with the space after it.
            if (!isActive(node.from)) {
              const end = state.doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
              decos.push(hidden.range(node.from, end));
            }
            return;
          }
          case "Emphasis":
            decos.push(Decoration.mark({ class: "cm-md-em" }).range(node.from, node.to));
            return;
          case "StrongEmphasis":
            decos.push(Decoration.mark({ class: "cm-md-strong" }).range(node.from, node.to));
            return;
          case "Strikethrough":
            decos.push(Decoration.mark({ class: "cm-md-strike" }).range(node.from, node.to));
            return;
          case "InlineCode":
            decos.push(Decoration.mark({ class: "cm-md-code" }).range(node.from, node.to));
            return;
          case "EmphasisMark":
          case "StrikethroughMark":
            if (!isActive(node.from)) decos.push(hidden.range(node.from, node.to));
            return;
          case "CodeMark":
            // Inline code backticks hide; fences of code blocks stay (dimmed).
            if (node.node.parent?.name === "InlineCode" && !isActive(node.from)) decos.push(hidden.range(node.from, node.to));
            else decos.push(Decoration.mark({ class: "cm-md-mark" }).range(node.from, node.to));
            return;
          case "Link": {
            decos.push(Decoration.mark({ class: "cm-md-link" }).range(node.from, node.to));
            if (!isActive(node.from)) {
              const cursor = node.node.cursor();
              if (cursor.firstChild()) {
                do {
                  if (cursor.name === "LinkMark" || cursor.name === "URL" || cursor.name === "LinkTitle") {
                    decos.push(hidden.range(cursor.from, cursor.to));
                  }
                } while (cursor.nextSibling());
              }
            }
            return false;
          }
          case "URL":
          case "Autolink":
            decos.push(Decoration.mark({ class: "cm-md-link" }).range(node.from, node.to));
            return;
          case "Blockquote":
            for (let pos = node.from; pos <= node.to; ) {
              const line = state.doc.lineAt(pos);
              lineClass(line.from, "cm-md-quote");
              pos = line.to + 1;
            }
            return;
          case "QuoteMark":
            if (!isActive(node.from)) {
              const end = state.doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
              decos.push(hidden.range(node.from, end));
            }
            return;
          case "FencedCode":
          case "CodeBlock":
            for (let pos = node.from; pos <= node.to; ) {
              const line = state.doc.lineAt(pos);
              lineClass(line.from, "cm-md-codeblock");
              pos = line.to + 1;
            }
            return;
          case "HorizontalRule":
            lineClass(node.from, "cm-md-hr");
            if (!isActive(node.from)) decos.push(hidden.range(node.from, node.to));
            return;
          case "ListMark": {
            const item = node.node.parent;
            const task = item?.getChild("Task");
            if (task && !isActive(node.from)) {
              // "- [ ] " shows as just the checkbox.
              decos.push(hidden.range(node.from, Math.min(node.to + 1, task.from)));
            } else {
              decos.push(Decoration.mark({ class: "cm-md-listmark" }).range(node.from, node.to));
            }
            return;
          }
          case "TaskMarker": {
            const checked = /x/i.test(state.doc.sliceString(node.from, node.to));
            decos.push(Decoration.replace({ widget: new CheckboxWidget(checked) }).range(node.from, node.to));
            if (checked) lineClass(node.from, "cm-md-task-done");
            else lineClass(node.from, "cm-md-task");
            return;
          }
        }
      },
    });
  }
  return Decoration.set(decos, true);
}

const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildPreview(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) {
        this.decorations = buildPreview(u.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

/** Toggles the checkbox of the task line at `pos`. */
function toggleTaskAt(view: EditorView, pos: number): boolean {
  const line = view.state.doc.lineAt(pos);
  const m = /^(\s*[-*+][ \t]+\[)([ xX])\]/.exec(line.text);
  if (!m) return false;
  const at = line.from + m[1]!.length;
  view.dispatch({ changes: { from: at, to: at + 1, insert: m[2] === " " ? "x" : " " } });
  return true;
}

export type NoteLinkTarget = { kind: "task"; id: number } | { kind: "note"; id: number } | { kind: "url"; url: string };

function linkAt(view: EditorView, pos: number): string | null {
  let node = syntaxTree(view.state).resolveInner(pos, 1);
  for (let n: typeof node | null = node; n; n = n.parent) {
    if (n.name === "URL" || n.name === "Autolink") return view.state.doc.sliceString(n.from, n.to).replace(/^<|>$/g, "");
    if (n.name === "Link") {
      const url = n.getChild("URL");
      return url ? view.state.doc.sliceString(url.from, url.to) : null;
    }
    node = n;
  }
  return null;
}

function parseLink(url: string): NoteLinkTarget | null {
  const a1 = /^a1:\/\/(tasks|notes)\/(\d+)$/.exec(url);
  if (a1) return { kind: a1[1] === "tasks" ? "task" : "note", id: Number(a1[2]) };
  if (/^https?:\/\//i.test(url)) return { kind: "url", url };
  return null;
}

const theme = EditorView.theme({
  "&": { fontSize: "var(--text-base)", color: "var(--color-foreground)", backgroundColor: "transparent" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "1.65", overflow: "visible" },
  ".cm-content": { padding: "4px 0 40vh", caretColor: "var(--color-foreground)" },
  ".cm-line": { padding: "0" },
  ".cm-placeholder": { color: "var(--color-muted-foreground)" },
  ".cm-md-h": { fontWeight: "600", letterSpacing: "var(--tracking-heading)" },
  ".cm-md-h1": { fontSize: "var(--text-2xl)", lineHeight: "1.3", paddingTop: "0.6em" },
  ".cm-md-h2": { fontSize: "var(--text-lg)", lineHeight: "1.35", paddingTop: "0.5em" },
  ".cm-md-h3": { fontSize: "var(--text-base)", paddingTop: "0.35em" },
  ".cm-md-strong": { fontWeight: "600" },
  ".cm-md-em": { fontStyle: "italic" },
  ".cm-md-strike": { textDecoration: "line-through", color: "var(--color-muted-foreground)" },
  ".cm-md-code": {
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: "0.88em",
    backgroundColor: "var(--color-muted)",
    borderRadius: "4px",
    padding: "1px 4px",
  },
  ".cm-md-codeblock": {
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: "0.88em",
    backgroundColor: "var(--color-muted)",
    padding: "0 10px !important",
  },
  ".cm-md-mark, .cm-md-listmark": { color: "var(--color-muted-foreground)" },
  ".cm-md-link": { color: "var(--app-tint)", textDecoration: "underline", textDecorationColor: "color-mix(in oklab, currentColor 35%, transparent)", textUnderlineOffset: "3px" },
  ".cm-md-quote": { borderLeft: "3px solid var(--color-border)", paddingLeft: "12px !important", color: "var(--color-muted-foreground)" },
  ".cm-md-hr": { borderBottom: "1px solid var(--color-border)", lineHeight: "0.9" },
  ".cm-md-task-done": { color: "var(--color-muted-foreground)", textDecoration: "line-through", textDecorationColor: "color-mix(in oklab, currentColor 45%, transparent)" },
  ".cm-md-checkbox": {
    display: "inline-block",
    width: "1.05em",
    height: "1.05em",
    marginRight: "0.45em",
    verticalAlign: "-0.17em",
    border: "1.6px solid color-mix(in oklab, var(--color-foreground) 38%, transparent)",
    borderRadius: "50%",
    cursor: "pointer",
    boxSizing: "border-box",
  },
  ".cm-md-checkbox.is-checked": {
    backgroundColor: "var(--app-tint)",
    borderColor: "var(--app-tint)",
    backgroundImage:
      "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M4 8.5l2.6 2.5L12 5.5' fill='none' stroke='white' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")",
    backgroundSize: "100% 100%",
  },
});

export type NoteEditorOptions = {
  parent: HTMLElement;
  body: string;
  placeholder: string;
  editable: boolean;
  /** Called after every local edit (not after loading someone else's text). */
  onChange: () => void;
  onOpenLink: (target: NoteLinkTarget) => void;
};

export function createNoteEditor(opts: NoteEditorOptions): EditorView {
  const extensions: Extension[] = [
    history(),
    // The Markdown language alone: markdown() would also pull in HTML, CSS and JavaScript support
    // for embedded code, which notes don't need.
    new LanguageSupport(markdownLanguage),
    keymap.of([
      { key: "Mod-Enter", run: (view) => toggleTaskAt(view, view.state.selection.main.head) },
      ...markdownKeymap,
      ...defaultKeymap,
      ...historyKeymap,
      indentWithTab,
    ]),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ spellcheck: "true", autocapitalize: "sentences", "aria-label": opts.placeholder }),
    EditorState.readOnly.of(!opts.editable),
    EditorView.editable.of(opts.editable),
    placeholderExt(opts.placeholder),
    livePreview,
    theme,
    EditorView.domEventHandlers({
      mousedown(event, view) {
        const target = event.target as HTMLElement;
        if (target.classList.contains("cm-md-checkbox")) {
          event.preventDefault();
          return opts.editable && toggleTaskAt(view, view.posAtDOM(target));
        }
        if (event.metaKey || event.ctrlKey) {
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
          const url = pos === null ? null : linkAt(view, pos);
          const link = url ? parseLink(url) : null;
          if (link) {
            event.preventDefault();
            opts.onOpenLink(link);
            return true;
          }
        }
        return false;
      },
    }),
    EditorView.updateListener.of((u) => {
      if (u.docChanged && !u.transactions.some((tr) => tr.annotation(remoteLoad))) opts.onChange();
    }),
  ];
  return new EditorView({ state: createNoteState(opts.body, extensions), parent: opts.parent });
}
