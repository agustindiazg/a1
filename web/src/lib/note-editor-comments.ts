// Comments in the note editor: a `c` marker on a line (see note-line-markers.ts), a 💬 in the left
// margin of each commented line (and of a line that can take one, on hover), and the comment being
// written, right under its line.

import { MapMode, StateEffect, StateField, type EditorState, type Extension, type Range, type RangeSet, type TransactionSpec } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, keymap } from "@codemirror/view";
import { commentableLines, type LineId } from "../../../shared/note-lines.ts";
import { TaskIdMarker, setTaskIds, taskIdsField } from "./note-line-markers.ts";

/** The comments that exist (not deleted), so only their lines show a 💬; set from the comments list. */
const setKnownComments = StateEffect.define<ReadonlySet<number>>();

const knownCommentsField = StateField.define<ReadonlySet<number>>({
  create: () => new Set(),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setKnownComments)) return e.value;
    return value;
  },
});

/**
 * Where a comment being written will be anchored: a position that follows edits made meanwhile, and
 * whether its form shows under that line (`inline`) or in the panel.
 */
type PendingAnchor = { pos: number; inline: boolean };

const setPendingAnchor = StateEffect.define<PendingAnchor | null>();

const pendingAnchorField = StateField.define<PendingAnchor | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setPendingAnchor)) return e.value;
    if (value === null || !tr.docChanged) return value;
    const pos = tr.changes.mapPos(value.pos, 1, MapMode.TrackDel);
    return pos === null ? null : { ...value, pos };
  },
});

/** The lines (1-based) whose kind can take a comment, worked out once per change of the text. */
const commentableField = StateField.define<ReadonlySet<number>>({
  create: (state) => commentableSet(state),
  update: (value, tr) => (tr.docChanged ? commentableSet(tr.state) : value),
});

function commentableSet(state: EditorState): ReadonlySet<number> {
  return new Set(commentableLines(state.doc.toString()).map((l) => l.index + 1));
}

/** What the line at `pos` holds: the comment anchored to it, or whether it can take one. */
export type CommentTarget = { line: number; text: string; commentId: number | null; canComment: boolean };

function markerOnLine(state: EditorState, line: number): LineId | null {
  const { from } = state.doc.line(line);
  let found: LineId | null = null;
  state.field(taskIdsField).between(from, from, (_from, _to, marker) => {
    found ??= marker.id;
  });
  return found;
}

export function commentTargetAt(state: EditorState, pos: number): CommentTarget {
  const line = state.doc.lineAt(pos);
  const marker = markerOnLine(state, line.number);
  const commentId = marker?.startsWith("c") ? Number(marker.slice(1)) : null;
  return { line: line.number, text: line.text, commentId, canComment: marker === null && state.field(commentableField).has(line.number) };
}

/** Puts comment `id` on the line at `pos`, if that line can take it; null otherwise. */
export function anchorCommentSpec(state: EditorState, id: number, pos: number): TransactionSpec | null {
  if (!commentTargetAt(state, pos).canComment) return null;
  const without = removeMarker(state, `c${id}`);
  const marker = new TaskIdMarker(`c${id}`).range(state.doc.lineAt(pos).from);
  return { effects: setTaskIds.of(without.update({ add: [marker], sort: true })) };
}

/** Takes comment `id` off its line (the comment becomes loose). */
export function detachCommentSpec(state: EditorState, id: number): TransactionSpec {
  return { effects: setTaskIds.of(removeMarker(state, `c${id}`)) };
}

function removeMarker(state: EditorState, id: LineId): RangeSet<TaskIdMarker> {
  return state.field(taskIdsField).update({ filter: (_from, _to, marker) => marker.id !== id });
}

/** The line (1-based) comment `id` is anchored to, or null when it's loose. */
export function commentLineOf(state: EditorState, id: number): number | null {
  let line: number | null = null;
  state.field(taskIdsField).between(0, state.doc.length, (from, _to, marker) => {
    if (marker.id === `c${id}` && line === null) line = state.doc.lineAt(from).number;
  });
  return line;
}

export function knownCommentsSpec(ids: ReadonlySet<number>): TransactionSpec {
  return { effects: setKnownComments.of(ids) };
}

/** Remembers where the comment being written goes (null forgets it); `inline` puts its form under the line. */
export function pendingAnchorSpec(pos: number | null, inline = true): TransactionSpec {
  return { effects: setPendingAnchor.of(pos === null ? null : { pos, inline }) };
}

export function pendingAnchor(state: EditorState): number | null {
  return state.field(pendingAnchorField)?.pos ?? null;
}

/** The comment being written: an element the note view renders its form into, under the line. */
class ComposerWidget extends WidgetType {
  readonly host: HTMLElement;
  constructor(host: HTMLElement) {
    super();
    this.host = host;
  }
  override eq(other: ComposerWidget): boolean {
    return other.host === this.host;
  }
  toDOM(): HTMLElement {
    this.host.className = "cm-comment-composer";
    return this.host;
  }
  override get estimatedHeight(): number {
    return 160;
  }
}

/** Marks each line for its 💬: commented, able to take a comment, the cursor's, the one being commented. */
function commentDecorations(composerHost: HTMLElement): Extension {
  return EditorView.decorations.compute([taskIdsField, knownCommentsField, pendingAnchorField, commentableField, "selection"], (state) => {
    const known = state.field(knownCommentsField);
    const pending = state.field(pendingAnchorField);
    const pendingLine = pending === null ? null : state.doc.lineAt(pending.pos).number;
    const cursorLine = state.doc.lineAt(state.selection.main.head).number;
    const decos: Range<Decoration>[] = [];
    const commented = new Set<number>();
    state.field(taskIdsField).between(0, state.doc.length, (from, _to, marker) => {
      const line = state.doc.lineAt(from);
      commented.add(line.number);
      const id = marker.id.startsWith("c") ? Number(marker.id.slice(1)) : null;
      if (id === null || !known.has(id)) return;
      decos.push(Decoration.line({ class: "cm-comment-line", attributes: { "data-comment-id": String(id) } }).range(line.from));
    });
    if (!state.readOnly) {
      for (const n of state.field(commentableField)) {
        if (commented.has(n)) continue;
        const cls = ["cm-commentable", n === cursorLine && "cm-comment-cursor", n === pendingLine && "cm-comment-pending"].filter(Boolean).join(" ");
        decos.push(Decoration.line({ class: cls }).range(state.doc.line(n).from));
      }
    }
    if (pendingLine !== null && pending?.inline) decos.push(Decoration.widget({ widget: new ComposerWidget(composerHost), block: true, side: 1 }).range(state.doc.line(pendingLine).to));
    return Decoration.set(decos, true);
  });
}

/** The fields every note state carries for comments (see createNoteState). */
export const commentFields: Extension = [knownCommentsField, pendingAnchorField, commentableField];

export type CommentEditorOptions = {
  /** The 💬 in the margin of a commented line was clicked. */
  onOpenComment: (id: number) => void;
  /** The 💬 in the margin of a line without a comment was clicked: write one for the line at `pos`. */
  onComposeAt: (pos: number) => void;
  /** Mod-Alt-M: comment the line the cursor is on (or open its comment). */
  onCommentLine: () => void;
  /** The cursor moved to another line, or the line changed what it can take. */
  onTargetChange: (target: CommentTarget) => void;
  /** Where the form for the comment being written is rendered; the editor puts it under its line. */
  composerHost: HTMLElement;
};

function sameTarget(a: CommentTarget, b: CommentTarget): boolean {
  return a.line === b.line && a.text === b.text && a.commentId === b.commentId && a.canComment === b.canComment;
}

/** The line whose 💬 was clicked: the icon sits in the margin, left of where the text starts. */
function marginLine(event: MouseEvent): HTMLElement | null {
  const line = event.target instanceof Element ? event.target.closest<HTMLElement>(".cm-comment-line, .cm-commentable") : null;
  if (!line || event.clientX >= line.getBoundingClientRect().left) return null;
  return line;
}

/** The editor side of comments: the 💬 in the margin, its clicks, the shortcut and the cursor's target. */
export function commentEditing(opts: CommentEditorOptions): Extension {
  let lastTarget: CommentTarget | null = null;
  return [
    keymap.of([
      {
        key: "Mod-Alt-m",
        run: () => {
          opts.onCommentLine();
          return true;
        },
      },
    ]),
    commentDecorations(opts.composerHost),
    marginTheme,
    EditorView.domEventHandlers({
      mousedown(event, view) {
        const line = marginLine(event);
        if (!line) return false;
        event.preventDefault();
        const id = line.dataset["commentId"];
        if (id) opts.onOpenComment(Number(id));
        else opts.onComposeAt(view.posAtDOM(line, 0));
        return true;
      },
    }),
    EditorView.updateListener.of((u) => {
      // The first update reports where the cursor starts; later ones only when the line might differ.
      if (lastTarget && !u.docChanged && !u.selectionSet && !u.transactions.some((tr) => tr.effects.some((e) => e.is(setTaskIds)))) return;
      const next = commentTargetAt(u.state, u.state.selection.main.head);
      if (!lastTarget || !sameTarget(next, lastTarget)) opts.onTargetChange(next);
      lastTarget = next;
    }),
  ];
}

// lucide "message-square-text" and "message-square-plus", as masks so they take the tint.
const svg = (paths: string) =>
  `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'/%3E${paths}%3C/svg%3E")`;
const textIcon = svg("%3Cpath d='M13 8H7'/%3E%3Cpath d='M17 12H7'/%3E");
const plusIcon = svg("%3Cpath d='M12 7v6'/%3E%3Cpath d='M9 10h6'/%3E");

const muted = "color-mix(in oklab, var(--color-muted-foreground) 70%, transparent)";
const tint = "var(--app-tint, #2563eb)";

const marginTheme = EditorView.theme({
  ".cm-comment-line, .cm-commentable": { position: "relative" },
  // The 💬 sits in a strip that fills the margin up to the text and the line's whole height, so
  // the pointer never leaves the line on its way from the text to the icon.
  ".cm-comment-line::before, .cm-commentable::before": {
    content: '""',
    position: "absolute",
    left: "-36px",
    width: "36px",
    height: "1lh",
    cursor: "pointer",
    maskRepeat: "no-repeat",
    maskSize: "16px 16px",
    maskPosition: "10px 50%",
  },
  ".cm-comment-line::before": { backgroundColor: tint, opacity: "0.8", maskImage: textIcon },
  ".cm-comment-line:hover::before": { opacity: "1" },
  // Lines without a comment show where to add one only on hover, the margin's included (the
  // cursor's line on touch screens, where an invisible strip would catch stray taps).
  ".cm-commentable::before": { display: "none", backgroundColor: "transparent", maskImage: plusIcon },
  "@media (hover: hover)": {
    ".cm-commentable::before": { display: "block" },
    ".cm-commentable:hover::before": { backgroundColor: muted },
  },
  "@media (hover: none)": { ".cm-commentable.cm-comment-cursor::before": { display: "block", backgroundColor: muted } },
  ".cm-commentable.cm-comment-pending::before": { display: "block", backgroundColor: tint },
  "@media (max-width: 767px)": { ".cm-comment-line::before, .cm-commentable::before": { left: "-20px", width: "20px", maskSize: "15px 15px", maskPosition: "2px 50%" } },
  ".cm-comment-composer": { whiteSpace: "normal", fontSize: "14px", lineHeight: "1.4", padding: "6px 0 10px" },
});
