// Comments in the note editor: a `c` marker on a line (see note-line-markers.ts), a 💬 at the end of
// each commented line, and where a comment being written will go.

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

/** Where a comment being written will be anchored: a position that follows edits made meanwhile. */
const setPendingAnchor = StateEffect.define<number | null>();

const pendingAnchorField = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setPendingAnchor)) return e.value;
    return value === null || !tr.docChanged ? value : tr.changes.mapPos(value, 1, MapMode.TrackDel);
  },
});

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
  const commentable = new Set(commentableLines(state.doc.toString()).map((l) => l.index + 1));
  return { line: line.number, text: line.text, commentId, canComment: marker === null && commentable.has(line.number) };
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

/** Remembers where the comment being written goes (null forgets it). */
export function pendingAnchorSpec(pos: number | null): TransactionSpec {
  return { effects: setPendingAnchor.of(pos) };
}

export function pendingAnchor(state: EditorState): number | null {
  return state.field(pendingAnchorField);
}

class CommentBadge extends WidgetType {
  readonly id: number;
  readonly label: string;
  constructor(id: number, label: string) {
    super();
    this.id = id;
    this.label = label;
  }
  override eq(other: CommentBadge): boolean {
    return other.id === this.id && other.label === this.label;
  }
  toDOM(): HTMLElement {
    const badge = document.createElement("button");
    badge.type = "button";
    badge.className = "cm-comment-badge";
    badge.dataset["commentId"] = String(this.id);
    badge.setAttribute("aria-label", this.label);
    badge.title = this.label;
    return badge;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

function commentBadges(label: string): Extension {
  return EditorView.decorations.compute([taskIdsField, knownCommentsField, "doc"], (state) => {
    const known = state.field(knownCommentsField);
    const badges: Range<Decoration>[] = [];
    state.field(taskIdsField).between(0, state.doc.length, (from, _to, marker) => {
      const id = marker.id.startsWith("c") ? Number(marker.id.slice(1)) : null;
      if (id === null || !known.has(id)) return;
      const end = state.doc.lineAt(from).to;
      badges.push(Decoration.widget({ widget: new CommentBadge(id, label), side: 1 }).range(end));
    });
    return Decoration.set(badges, true);
  });
}

/** The fields every note state carries for comments (see createNoteState). */
export const commentFields: Extension = [knownCommentsField, pendingAnchorField];

export type CommentEditorOptions = {
  /** The 💬 at the end of a commented line was clicked. */
  onOpenComment: (id: number) => void;
  /** Mod-Alt-M: comment the line the cursor is on (or open its comment). */
  onCommentLine: () => void;
  /** The cursor moved to another line, or the line changed what it can take. */
  onTargetChange: (target: CommentTarget) => void;
  /** Accessible name of the 💬 on a commented line. */
  commentLabel: string;
};

function sameTarget(a: CommentTarget, b: CommentTarget): boolean {
  return a.line === b.line && a.text === b.text && a.commentId === b.commentId && a.canComment === b.canComment;
}

/** The editor side of comments: the 💬 badges, their clicks, the shortcut and the cursor's target. */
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
    commentBadges(opts.commentLabel),
    badgeTheme,
    EditorView.domEventHandlers({
      mousedown(event) {
        const badge = event.target instanceof Element ? event.target.closest<HTMLElement>(".cm-comment-badge") : null;
        if (!badge) return false;
        event.preventDefault();
        opts.onOpenComment(Number(badge.dataset["commentId"]));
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

const badgeTheme = EditorView.theme({
  ".cm-comment-badge": {
    display: "inline-block",
    width: "1.25em",
    height: "1.1em",
    marginLeft: "0.4em",
    verticalAlign: "-0.18em",
    border: "0",
    padding: "0",
    cursor: "pointer",
    backgroundColor: "var(--app-tint, #2563eb)",
    opacity: "0.75",
    // lucide "message-square-text", as a mask so it takes the tint.
    mask: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'/%3E%3Cpath d='M13 8H7'/%3E%3Cpath d='M17 12H7'/%3E%3C/svg%3E\") center / contain no-repeat",
  },
  ".cm-comment-badge:hover": { opacity: "1" },
});
