// Comments in the note editor: a `c` marker on a line (see note-line-markers.ts), a 💬 in the left
// margin of each commented line, comment mode (a click or Enter on a line comments it), and the
// comment being written, right under its line.

import { invertedEffects } from "@codemirror/commands";
import { MapMode, Prec, StateEffect, StateField, type EditorState, type Extension, type Range, type RangeSet, type Transaction, type TransactionSpec } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, keymap } from "@codemirror/view";
import { commentableLines, type LineId } from "../../../shared/note-lines.ts";
import { commentMarginTheme } from "./note-editor-comment-theme.ts";
import { TaskIdMarker, remoteLoad, restoreMarkers, setTaskIds, taskIdsField } from "./note-line-markers.ts";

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
 * Comment mode: the text is read-only, the pointer is a 💬 and clicking (tapping) a line, or Enter on
 * the cursor's, writes a comment for it. Off, the editor shows only the comments there are. On a
 * touch screen (`touch`) the text isn't even focusable, so a tap doesn't bring up the keyboard.
 */
type CommentMode = { on: boolean; touch: boolean };

const setCommentMode = StateEffect.define<CommentMode>();

export const commentModeField = StateField.define<CommentMode>({
  create: () => ({ on: false, touch: false }),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setCommentMode)) return e.value;
    return value;
  },
});

export function commentModeSpec(on: boolean, touch = false): TransactionSpec {
  return { effects: setCommentMode.of({ on, touch }) };
}

function inCommentMode(state: EditorState): boolean {
  return state.field(commentModeField).on;
}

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

/**
 * The lines without a comment that can take one, in comment mode, with the cursor's (where Enter
 * comments) marked; outside it, only the line whose comment is being written (⌥⌘M) shows where it goes.
 */
function offerDecorations(state: EditorState, commented: ReadonlySet<number>, pendingLine: number | null): Range<Decoration>[] {
  const offering = inCommentMode(state);
  const cursorLine = state.doc.lineAt(state.selection.main.head).number;
  const decos: Range<Decoration>[] = [];
  for (const n of state.field(commentableField)) {
    if (commented.has(n) || (!offering && n !== pendingLine)) continue;
    const cls = n === pendingLine ? "cm-commentable cm-comment-pending" : offering && n === cursorLine ? "cm-commentable cm-comment-target" : "cm-commentable";
    decos.push(Decoration.line({ class: cls }).range(state.doc.line(n).from));
  }
  return decos;
}

/** Marks each line for its 💬: commented, able to take a comment (in comment mode), the one being commented. */
function commentDecorations(composerHost: HTMLElement): Extension {
  return EditorView.decorations.compute([taskIdsField, knownCommentsField, pendingAnchorField, commentableField, commentModeField, "selection"], (state) => {
    const known = state.field(knownCommentsField);
    const pending = state.field(pendingAnchorField);
    const pendingLine = pending === null ? null : state.doc.lineAt(pending.pos).number;
    const decos: Range<Decoration>[] = [];
    const commented = new Set<number>();
    state.field(taskIdsField).between(0, state.doc.length, (from, _to, marker) => {
      const line = state.doc.lineAt(from);
      commented.add(line.number);
      const id = marker.id.startsWith("c") ? Number(marker.id.slice(1)) : null;
      if (id === null || !known.has(id)) return;
      decos.push(Decoration.line({ class: "cm-comment-line", attributes: { "data-comment-id": String(id) } }).range(line.from));
    });
    decos.push(...offerDecorations(state, commented, pendingLine));
    if (pendingLine !== null && pending?.inline) decos.push(Decoration.widget({ widget: new ComposerWidget(composerHost), block: true, side: 1 }).range(state.doc.line(pendingLine).to));
    return Decoration.set(decos, true);
  });
}

function commentMarkers(state: EditorState): Map<LineId, number> {
  const found = new Map<LineId, number>();
  state.field(taskIdsField).between(0, state.doc.length, (from, _to, marker) => {
    if (marker.id.startsWith("c")) found.set(marker.id, from);
  });
  return found;
}

/** The comments `tr` took off their line by deleting it or joining it into another, with where they were. */
function loosenedBy(tr: Transaction): { id: LineId; pos: number }[] {
  if (!tr.docChanged) return [];
  const after = commentMarkers(tr.state);
  return [...commentMarkers(tr.startState)].filter(([id]) => !after.has(id)).map(([id, pos]) => ({ id, pos }));
}

/** Undoing the edit puts the comments it took off their lines back on them. */
const restoreOnUndo = invertedEffects.of((tr) => {
  if (tr.effects.some((e) => e.is(setTaskIds))) return [];
  const loosened = loosenedBy(tr);
  return loosened.length ? [restoreMarkers.of(loosened)] : [];
});

/** The fields every note state carries for comments (see createNoteState). */
export const commentFields: Extension = [knownCommentsField, pendingAnchorField, commentableField, commentModeField, restoreOnUndo];

/** Whether `tr` was a local edit (not a load, undo or redo) that left a known comment without its line. */
function loosensComment(tr: Transaction): boolean {
  if (tr.annotation(remoteLoad) || tr.isUserEvent("undo") || tr.isUserEvent("redo")) return false;
  if (tr.effects.some((e) => e.is(setTaskIds))) return false;
  const known = tr.startState.field(knownCommentsField);
  return loosenedBy(tr).some((m) => known.has(Number(m.id.slice(1))));
}

export type CommentEditorOptions = {
  /** The 💬 in the margin of a commented line was clicked. */
  onOpenComment: (id: number) => void;
  /** The 💬 in the margin of a line without a comment was clicked: write one for the line at `pos`. */
  onComposeAt: (pos: number) => void;
  /** Mod-Alt-M: comment the line the cursor is on (or open its comment). */
  onCommentLine: () => void;
  /** The cursor moved to another line, or the line changed what it can take. */
  onTargetChange: (target: CommentTarget) => void;
  /** An edit deleted a commented line or joined it into another, so its comment is loose now. */
  onCommentsLoosened: () => void;
  /** A key that would edit the text was pressed in comment mode, where the text is read-only. */
  onTypeInMode: () => void;
  /** Tells screen readers how comment mode works, while it's on. */
  modeDescription: string;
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

function inComposer(event: Event): boolean {
  return event.target instanceof Element && event.target.closest(".cm-comment-composer") !== null;
}

/** In comment mode a click on a line writes a comment for it (or opens its comment), not moves the cursor. */
function commentModeClick(event: MouseEvent, view: EditorView, opts: CommentEditorOptions): boolean {
  if (!inCommentMode(view.state) || inComposer(event)) return false;
  event.preventDefault();
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
  if (pos !== null) opts.onComposeAt(pos);
  return true;
}

/** Keys that would change the text (the text is read-only in comment mode). */
function edits(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey) return false;
  return event.key.length === 1 || event.key === "Backspace" || event.key === "Delete";
}

/** Comment mode on a keyboard: Enter comments the cursor's line; typing says the text is read-only. */
const commentModeKeys = (opts: CommentEditorOptions) =>
  Prec.highest(
    EditorView.domEventHandlers({
      keydown(event, view) {
        if (!inCommentMode(view.state) || inComposer(event)) return false;
        if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.altKey) {
          event.preventDefault();
          opts.onCommentLine();
          return true;
        }
        if (!edits(event)) return false;
        event.preventDefault();
        opts.onTypeInMode();
        return true;
      },
    }),
  );

/** The editor's classes in comment mode, and what it tells screen readers. */
function commentModeAttributes(opts: CommentEditorOptions): Extension {
  return [
    EditorView.editorAttributes.compute([commentModeField, pendingAnchorField], (state): Record<string, string> => {
      if (!inCommentMode(state)) return {};
      return { class: state.field(pendingAnchorField) ? "cm-comment-mode cm-comment-composing" : "cm-comment-mode" };
    }),
    EditorView.contentAttributes.compute([commentModeField], (state): Record<string, string> => (inCommentMode(state) ? { "aria-description": opts.modeDescription } : {})),
  ];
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
    commentModeKeys(opts),
    commentDecorations(opts.composerHost),
    commentMarginTheme,
    commentModeAttributes(opts),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        const line = marginLine(event);
        if (line) {
          event.preventDefault();
          const id = line.dataset["commentId"];
          if (id) opts.onOpenComment(Number(id));
          else opts.onComposeAt(view.posAtDOM(line, 0));
          return true;
        }
        return commentModeClick(event, view, opts);
      },
    }),
    EditorView.updateListener.of((u) => {
      if (u.docChanged && u.transactions.some(loosensComment)) opts.onCommentsLoosened();
      // The first update reports where the cursor starts; later ones only when the line might differ.
      if (lastTarget && !u.docChanged && !u.selectionSet && !u.transactions.some((tr) => tr.effects.some((e) => e.is(setTaskIds)))) return;
      const next = commentTargetAt(u.state, u.state.selection.main.head);
      if (!lastTarget || !sameTarget(next, lastTarget)) opts.onTargetChange(next);
      lastTarget = next;
    }),
  ];
}
