// The pins in a note's margin: one per commented line, in its author's colour. Pins on consecutive
// lines would touch, so they zigzag; from three on (FOLD_AT) they fold into one capsule with their
// authors and how many there are, which opens back into its pins while the pointer is over it or one
// of its comments is open (the note view folds it again: useCommentPins).

import { StateEffect, StateField, type EditorState, type Range, type TransactionSpec } from "@codemirror/state";
import { Decoration, WidgetType } from "@codemirror/view";
import { FOLD_AT, commentRuns } from "./note-comments.ts";

/** A comment's pin: its author's initials (and photo, when they have one), their colour and the initials', and its name for screen readers. */
export type CommentPin = { initials: string; color: string; ink: string; photo: string | null; label: string };

export type PinEvents = {
  /** A comment's pin was clicked (or its line, in comment mode, or a folded run): open its card. */
  onOpenComment: (id: number) => void;
  /** The pointer went over a comment's pin (null: off it). */
  onPinHover: (id: number | null) => void;
  /** The pointer went over a folded run, known by its first comment: open it into its pins. */
  onRunHover: (first: number) => void;
  /** What a folded run of `count` comments is called, for screen readers. */
  runLabel: (count: number) => string;
};

/** The run open into its pins while the pointer is over it, by its first comment (null: none). */
const setUnfoldedRun = StateEffect.define<number | null>();

export const unfoldedRunField = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setUnfoldedRun)) return e.value;
    return value;
  },
});

export function unfoldRunSpec(first: number | null): TransactionSpec {
  return { effects: setUnfoldedRun.of(first) };
}

function samePin(a: CommentPin, b: CommentPin): boolean {
  return a.initials === b.initials && a.color === b.color && a.ink === b.ink && a.photo === b.photo && a.label === b.label;
}

/** A face in a pin or a folded run: the author's colour, initials (drawn from an attribute, so the line's text stays the line's) and photo. */
function paintFace(el: HTMLElement, pin: CommentPin) {
  el.style.setProperty("--pin", pin.color);
  el.style.setProperty("--pin-ink", pin.ink);
  el.dataset["initials"] = pin.initials;
  if (!pin.photo) return;
  const img = document.createElement("img");
  img.alt = "";
  img.src = pin.photo;
  img.addEventListener("error", () => img.remove());
  el.append(img);
}

/** How a pin shows: open (its card is), moved toward the text (`step`, every other one in a run), in a folding run (by its first comment). */
type PinLook = { open: boolean; step: boolean; run: number | null };

/**
 * A comment's pin, in the margin right of its line (left of it on a phone): a rounded drop with its
 * author's initials or photo. `id` null is the pin of the comment being written. It handles its own
 * clicks, so a click on it never moves the cursor.
 */
export class PinWidget extends WidgetType {
  readonly id: number | null;
  readonly pin: CommentPin;
  readonly look: PinLook;
  readonly events: PinEvents;
  constructor(id: number | null, pin: CommentPin, look: PinLook, events: PinEvents) {
    super();
    this.id = id;
    this.pin = pin;
    this.look = look;
    this.events = events;
  }
  override eq(other: PinWidget): boolean {
    const a = this.look;
    const b = other.look;
    return other.id === this.id && a.open === b.open && a.step === b.step && a.run === b.run && samePin(this.pin, other.pin);
  }
  toDOM(): HTMLElement {
    const el = document.createElement("span");
    const { open, step, run } = this.look;
    el.className = `cm-comment-pin${open ? " cm-comment-pin-open" : ""}${step ? " cm-comment-pin-step" : ""}${this.id === null ? " cm-comment-pin-draft" : ""}`;
    paintFace(el, this.pin);
    if (run !== null) el.dataset["commentRun"] = String(run);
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

/** A folded run: its first comment, how many, and the faces of up to two of their authors. */
type Run = { first: number; count: number; faces: CommentPin[] };

/**
 * A run of pins folded into one, on its first line: a capsule with the faces of its authors and how
 * many comments it holds. A click opens the first comment's card; the pointer over it opens it into its
 * pins. Open, it stays (unseen) where it was, so the pointer is still over the run.
 */
class RunWidget extends WidgetType {
  readonly run: Run;
  readonly unfolded: boolean;
  readonly events: PinEvents;
  constructor(run: Run, unfolded: boolean, events: PinEvents) {
    super();
    this.run = run;
    this.unfolded = unfolded;
    this.events = events;
  }
  override eq(other: RunWidget): boolean {
    const a = this.run;
    const b = other.run;
    const sameFaces = a.faces.length === b.faces.length && a.faces.every((f, i) => b.faces[i] !== undefined && samePin(f, b.faces[i]));
    return a.first === b.first && a.count === b.count && other.unfolded === this.unfolded && sameFaces;
  }
  toDOM(): HTMLElement {
    const { first, count, faces } = this.run;
    const el = document.createElement("span");
    el.className = `cm-comment-run${this.unfolded ? " cm-comment-run-unfolded" : ""}`;
    el.dataset["commentRun"] = String(first);
    el.dataset["count"] = String(count);
    el.setAttribute("role", "button");
    el.setAttribute("aria-label", this.events.runLabel(count));
    for (const pin of faces) {
      const face = document.createElement("span");
      face.className = "cm-comment-face";
      paintFace(face, pin);
      el.append(face);
    }
    el.addEventListener("mousedown", (event) => event.preventDefault());
    el.addEventListener("click", () => this.events.onOpenComment(first));
    el.addEventListener("mouseenter", () => this.events.onRunHover(first));
    return el;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

/** A commented line's pin to place: its comment, the pin, where its line starts and which line it is. */
export type PlacedPin = { id: number; pin: CommentPin; from: number; line: number };

/** The capsule of a run that folds, and while folded, the rail along the lines it holds. */
function runDecorations(run: readonly PlacedPin[], unfolded: boolean, events: PinEvents): Range<Decoration>[] {
  const [head] = run;
  if (!head) return [];
  const faces = [...new Map(run.map((p) => [p.pin.color + p.pin.initials, p.pin])).values()].slice(0, 2);
  const capsule = new RunWidget({ first: head.id, count: run.length, faces }, unfolded, events);
  const decos = [Decoration.widget({ widget: capsule, side: -2 }).range(head.from)];
  if (unfolded) return decos;
  run.forEach((p, k) => {
    const place = k === 0 ? " cm-comment-rail-first" : k === run.length - 1 ? " cm-comment-rail-last" : "";
    decos.push(Decoration.line({ class: `cm-comment-rail${place}` }).range(p.from));
  });
  return decos;
}

/** The pins of the commented lines (`pins`, in the order of the text): zigzagging in runs, folded from FOLD_AT on. */
export function pinDecorations(state: EditorState, pins: readonly PlacedPin[], openId: number | null, events: PinEvents): Range<Decoration>[] {
  const unfoldedRun = state.field(unfoldedRunField);
  const decos: Range<Decoration>[] = [];
  for (const run of commentRuns(pins)) {
    const first = run[0]?.id ?? null;
    const folds = run.length >= FOLD_AT;
    const unfolded = folds && (first === unfoldedRun || run.some((p) => p.id === openId));
    if (folds) decos.push(...runDecorations(run, unfolded, events));
    if (folds && !unfolded) continue;
    run.forEach((p, k) => {
      const look = { open: p.id === openId, step: k % 2 === 1, run: folds ? first : null };
      decos.push(Decoration.widget({ widget: new PinWidget(p.id, p.pin, look, events), side: -1 }).range(p.from));
    });
  }
  return decos;
}
