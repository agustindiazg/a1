// Comments in the note editor: a `c` marker on a line (see note-line-markers.ts), a pin in the right
// margin of each commented line (its author's), comment mode (a click or Enter on a line comments it),
// and the line whose comment is open or being written, which stands out. The cards beside the pins
// are the note view's (NoteCommentFloats).

import { invertedEffects } from "@codemirror/commands";
import { MapMode, Prec, StateEffect, StateField, type EditorState, type Extension, type Range, type RangeSet, type Transaction, type TransactionSpec } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, keymap } from "@codemirror/view";
import { commentableLines, type LineId } from "../../../shared/note-lines.ts";
import { commentMarginTheme } from "./note-editor-comment-theme.ts";
import { TaskIdMarker, remoteLoad, restoreMarkers, setTaskIds, taskIdsField } from "./note-line-markers.ts";

/** A comment's pin: its author's initials (and photo, when they have one), their colour and the initials', and its name for screen readers. */
export type CommentPin = { initials: string; color: string; ink: string; photo: string | null; label: string };

/** The comments that exist (not deleted), so only their lines show a pin; set from the comments list. */
const setKnownComments = StateEffect.define<ReadonlyMap<number, CommentPin>>();

/** The note's comments that exist, by id; null until they've loaded. */
const knownCommentsField = StateField.define<ReadonlyMap<number, CommentPin> | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setKnownComments)) return e.value;
    return value;
  },
});

/** The comment whose card is open beside its pin: its pin and line stand out. */
const setOpenComment = StateEffect.define<number | null>();

const openCommentField = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setOpenComment)) return e.value;
    return value;
  },
});

export function openCommentSpec(id: number | null): TransactionSpec {
  return { effects: setOpenComment.of(id) };
}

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

/**
 * A deleted comment's id stays on its line, so undoing the delete puts it back there; until then the line
 * is free for another comment. (Before the comments have loaded every id counts.)
 */
function isDeletedComment(state: EditorState, id: LineId): boolean {
  const known = state.field(knownCommentsField);
  return known !== null && id.startsWith("c") && !known.has(Number(id.slice(1)));
}

function markerOnLine(state: EditorState, line: number): LineId | null {
  const { from } = state.doc.line(line);
  let found: LineId | null = null;
  state.field(taskIdsField).between(from, from, (_from, _to, marker) => {
    if (!isDeletedComment(state, marker.id)) found ??= marker.id;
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
  const { from } = state.doc.lineAt(pos);
  // Its own id, wherever it was, and a deleted comment's that was holding this line.
  const without = state.field(taskIdsField).update({
    filter: (at, _to, marker) => marker.id !== `c${id}` && !(at === from && isDeletedComment(state, marker.id)),
  });
  const marker = new TaskIdMarker(`c${id}`).range(from);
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

export function knownCommentsSpec(pins: ReadonlyMap<number, CommentPin>): TransactionSpec {
  return { effects: setKnownComments.of(pins) };
}

/** Remembers where the comment being written goes (null forgets it); `inline` puts its card beside the line. */
export function pendingAnchorSpec(pos: number | null, inline = true): TransactionSpec {
  return { effects: setPendingAnchor.of(pos === null ? null : { pos, inline }) };
}

export function pendingAnchor(state: EditorState): number | null {
  return state.field(pendingAnchorField)?.pos ?? null;
}

type PinEvents = Pick<CommentEditorOptions, "onOpenComment" | "onPinHover">;

/**
 * A comment's pin, in the margin right of its line (left of it on a phone): a rounded drop with its
 * author's initials or photo. `id` null is the pin of the comment being written. It handles its own
 * clicks, so a click on it never moves the cursor.
 */
class PinWidget extends WidgetType {
  readonly id: number | null;
  readonly pin: CommentPin;
  readonly open: boolean;
  readonly events: PinEvents;
  constructor(id: number | null, pin: CommentPin, open: boolean, events: PinEvents) {
    super();
    this.id = id;
    this.pin = pin;
    this.open = open;
    this.events = events;
  }
  override eq(other: PinWidget): boolean {
    const a = this.pin;
    const b = other.pin;
    const samePin = a.initials === b.initials && a.color === b.color && a.ink === b.ink && a.photo === b.photo && a.label === b.label;
    return other.id === this.id && other.open === this.open && samePin;
  }
  toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = `cm-comment-pin${this.open ? " cm-comment-pin-open" : ""}${this.id === null ? " cm-comment-pin-draft" : ""}`;
    el.style.setProperty("--pin", this.pin.color);
    el.style.setProperty("--pin-ink", this.pin.ink);
    // Drawn from an attribute, so the line's text stays the line's.
    el.dataset["initials"] = this.pin.initials;
    if (this.pin.photo) {
      const img = document.createElement("img");
      img.alt = "";
      img.src = this.pin.photo;
      img.addEventListener("error", () => img.remove());
      el.append(img);
    }
    const id = this.id;
    if (id === null) {
      el.setAttribute("aria-hidden", "true");
      return el;
    }
    el.dataset["commentId"] = String(id);
    el.setAttribute("role", "button");
    el.setAttribute("aria-label", this.pin.label);
    el.addEventListener("mousedown", (event) => event.preventDefault());
    el.addEventListener("click", () => this.events.onOpenComment(id));
    el.addEventListener("mouseenter", () => this.events.onPinHover(id));
    el.addEventListener("mouseleave", () => this.events.onPinHover(null));
    return el;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

/**
 * The lines without a comment that can take one, in comment mode, with the cursor's (where Enter
 * comments) marked; outside it, only the line whose comment is being written (⌥⌘M).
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

/** The line under the pointer in comment mode (1-based): its text answers, like the open one's. */
const setHoverLine = StateEffect.define<number | null>();

const hoverLineField = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setHoverLine)) return e.value;
    return tr.docChanged ? null : value;
  },
});

/** In comment mode the text of the line under the pointer is tinted, when it takes a comment (or has one). */
const hoverDecorations = EditorView.decorations.compute([hoverLineField, commentModeField, pendingAnchorField, commentableField], (state) => {
  const n = state.field(hoverLineField);
  if (n === null || n > state.doc.lines || !inCommentMode(state) || state.field(pendingAnchorField)) return Decoration.none;
  const line = state.doc.line(n);
  if (!line.length || !state.field(commentableField).has(n)) return Decoration.none;
  return Decoration.set([Decoration.mark({ class: "cm-comment-hover" }).range(line.from, line.to)]);
});

/** Tracks the line under the pointer, in comment mode. */
function trackHover(event: MouseEvent, view: EditorView): boolean {
  const line = inCommentMode(view.state) && event.target instanceof Element ? event.target.closest(".cm-line") : null;
  const n = line ? view.state.doc.lineAt(view.posAtDOM(line)).number : null;
  if (n !== view.state.field(hoverLineField)) view.dispatch({ effects: setHoverLine.of(n) });
  return false;
}

/** The line at `from` stands out (its comment is open, or being written): its text, not the whole width. */
function activeLine(state: EditorState, from: number): Range<Decoration>[] {
  const line = state.doc.lineAt(from);
  return line.length ? [Decoration.mark({ class: "cm-comment-active" }).range(line.from, line.to)] : [];
}

/** Each commented line's pin, the lines that can take a comment (in comment mode), and the one being commented. */
function commentDecorations(opts: CommentEditorOptions): Extension {
  return EditorView.decorations.compute([taskIdsField, knownCommentsField, openCommentField, pendingAnchorField, commentableField, commentModeField, "selection"], (state) => {
    const known = state.field(knownCommentsField);
    const openId = state.field(openCommentField);
    const pending = state.field(pendingAnchorField);
    const pendingLine = pending === null ? null : state.doc.lineAt(pending.pos).number;
    const decos: Range<Decoration>[] = [];
    const commented = new Set<number>();
    state.field(taskIdsField).between(0, state.doc.length, (from, _to, marker) => {
      const line = state.doc.lineAt(from);
      if (isDeletedComment(state, marker.id)) return;
      commented.add(line.number);
      const id = marker.id.startsWith("c") ? Number(marker.id.slice(1)) : null;
      const pin = id === null ? undefined : known?.get(id);
      if (id === null || !pin) return;
      decos.push(Decoration.line({ class: "cm-comment-line", attributes: { "data-comment-id": String(id) } }).range(line.from));
      decos.push(Decoration.widget({ widget: new PinWidget(id, pin, id === openId, opts), side: -1 }).range(line.from));
      if (id === openId) decos.push(...activeLine(state, line.from));
    });
    decos.push(...offerDecorations(state, commented, pendingLine));
    if (pendingLine !== null && pending?.inline) {
      const from = state.doc.line(pendingLine).from;
      decos.push(Decoration.widget({ widget: new PinWidget(null, opts.myPin, true, opts), side: -1 }).range(from), ...activeLine(state, from));
    }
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
export const commentFields: Extension = [knownCommentsField, openCommentField, hoverLineField, pendingAnchorField, commentableField, commentModeField, restoreOnUndo];

/** Whether `tr` was a local edit (not a load, undo or redo) that left a known comment without its line. */
function loosensComment(tr: Transaction): boolean {
  if (tr.annotation(remoteLoad) || tr.isUserEvent("undo") || tr.isUserEvent("redo")) return false;
  if (tr.effects.some((e) => e.is(setTaskIds))) return false;
  const known = tr.startState.field(knownCommentsField);
  return loosenedBy(tr).some((m) => known?.has(Number(m.id.slice(1))) === true);
}

export type CommentEditorOptions = {
  /** A comment's pin was clicked (or its line, in comment mode): open its card. */
  onOpenComment: (id: number) => void;
  /** The pointer went over a comment's pin (null: off it). */
  onPinHover: (id: number | null) => void;
  /** A line was clicked in comment mode: write a comment for the line at `pos` (or open its comment). */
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
  /** The pin of the comment being written (the user's). */
  myPin: CommentPin;
  /** The text moved or resized: the cards beside the pins follow. */
  onLayout: () => void;
};

function sameTarget(a: CommentTarget, b: CommentTarget): boolean {
  return a.line === b.line && a.text === b.text && a.commentId === b.commentId && a.canComment === b.canComment;
}

/** In comment mode a click on a line writes a comment for it (or opens its comment), not moves the cursor. */
function commentModeClick(event: MouseEvent, view: EditorView, opts: CommentEditorOptions): boolean {
  if (!inCommentMode(view.state)) return false;
  event.preventDefault();
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
  if (pos !== null) opts.onComposeAt(pos);
  return true;
}

/** Keys that would change the text (the text is read-only in comment mode). C isn't one: it leaves the mode. */
function edits(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.key.toLowerCase() === "c") return false;
  return event.key.length === 1 || event.key === "Backspace" || event.key === "Delete";
}

/** Comment mode on a keyboard: Enter comments the cursor's line; typing says the text is read-only. */
const commentModeKeys = (opts: CommentEditorOptions) =>
  Prec.highest(
    EditorView.domEventHandlers({
      keydown(event, view) {
        if (!inCommentMode(view.state)) return false;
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

/** The editor side of comments: the pins, comment mode's clicks and keys, the shortcut and the cursor's target. */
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
    commentDecorations(opts),
    commentMarginTheme,
    commentModeAttributes(opts),
    hoverDecorations,
    EditorView.domEventHandlers({
      mousedown: (event, view) => commentModeClick(event, view, opts),
      mousemove: trackHover,
      mouseleave: (event, view) => trackHover(event, view),
    }),
    EditorView.updateListener.of((u) => {
      if (u.geometryChanged || u.docChanged) opts.onLayout();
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
