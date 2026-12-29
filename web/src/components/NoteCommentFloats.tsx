import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import {
  CommentActions,
  CommentComposeField,
  CommentEditor,
  CommentPreview,
  PinAvatar,
  authorName,
  editComment,
} from "@/components/NoteCommentCard";
import { fieldLabel } from "@/components/NoteCommentsPanel";
import type { NoteCommentActions } from "@/components/useNoteComments";
import { Button } from "@/components/ui/button";
import { formatRelativeTime } from "@/lib/dates";
import { t, tf, useLocale } from "@/lib/i18n";
import { commentRuns } from "@/lib/note-comments";
import { useStore } from "@/lib/store";
import type { NoteComment } from "../../../shared/types.ts";

/** A comment on a line: its line (1-based). */
type Anchored = { comment: NoteComment; line: number };

// Raised above the text, which matters most in dark mode: an elevated surface, a rim and a deep shadow.
const cardShell = "overflow-hidden rounded-xl border border-[var(--comment-border)] bg-[var(--app-surface-elevated)]";

type FloatingProps = {
  /** The text column the cards are placed in (positioned, so they scroll with the text). */
  column: RefObject<HTMLElement | null>;
  /** Finds the pin it goes beside, inside `column`; nothing shows while there's none. */
  pin: string;
  /** Bumped when the text moved: measure again. */
  layout: number;
  /** "below" the pin (a card), or "left" of it (a preview); see `below` and `leftOf`. */
  side: "below" | "left";
  width: number;
  kind: string;
  children: ReactNode;
};

type Spot = { left: number; top: number; origin: string };
/** The card's width and height. */
type Size = [number, number];

const clampX = (col: DOMRect, w: number, x: number) => Math.min(Math.max(x, 8), col.width - w - 8);

/** Below the pin, its right edge at the pin's; left of the pins instead when it would cover another pin. */
function below(col: DOMRect, pin: DOMRect, [w, h]: Size, others: DOMRect[]): Spot {
  const top = pin.bottom - col.top + 8;
  const left = clampX(col, w, pin.right - col.left - w);
  const covers = others.some(
    (o) =>
      o.top - col.top < top + h &&
      o.bottom - col.top > top &&
      o.right - col.left > left &&
      o.left - col.left < left + w,
  );
  return covers
    ? { left: clampX(col, w, pin.left - col.left - 10 - w), top, origin: "right top" }
    : { left, top, origin: "right top" };
}

/** Left of the pin, when that leaves the line's text clear (it ends at `textRight`); above it otherwise. */
function leftOf(col: DOMRect, pin: DOMRect, [w, h]: Size, textRight: number): Spot {
  const left = pin.left - col.left - w - 10;
  if (left >= 8 && col.left + left > textRight + 8) return { left, top: pin.top - col.top - 6, origin: "right top" };
  return { left: clampX(col, w, pin.right - col.left - w), top: pin.top - col.top - h - 8, origin: "right bottom" };
}

/** The pin's box widened to the left over the pins beside it (a run's zigzag), so a preview `h` tall left of it covers none. */
function clearOf(pin: DOMRect, h: number, others: DOMRect[]): DOMRect {
  const top = pin.top - 6;
  const left = Math.min(pin.left, ...others.filter((o) => o.top < top + h && o.bottom > top).map((o) => o.left));
  return new DOMRect(left, pin.top, pin.right - left, pin.height);
}

/** Where the text of the pin's line ends, on its rows (the pin itself aside). */
function textRightOf(pin: Element): number {
  const line = pin.closest(".cm-line");
  if (!line) return 0;
  const range = document.createRange();
  range.selectNodeContents(line);
  const left = pin.getBoundingClientRect().left;
  return Math.max(0, ...[...range.getClientRects()].map((r) => r.right).filter((right) => right < left - 2));
}

/** A card beside a pin, placed (before it's painted) from where the pin is now. */
function Floating({ column, pin, layout, side, width, kind, children }: FloatingProps) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    function measure() {
      const col = column.current;
      const target = col?.querySelector(pin);
      if (!el || !col || !target) {
        if (el) el.style.visibility = "hidden";
        return;
      }
      const c = col.getBoundingClientRect();
      const p = target.getBoundingClientRect();
      const w = Math.min(width, c.width - 16);
      el.style.width = `${w}px`;
      const h = el.offsetHeight;
      const others = [...col.querySelectorAll(".cm-comment-pin")]
        .filter((o) => o !== target)
        .map((o) => o.getBoundingClientRect());
      const spot = side === "left" ? leftOf(c, clearOf(p, h, others), [w, h], textRightOf(target)) : below(c, p, [w, h], others);
      el.style.left = `${spot.left}px`;
      el.style.top = `${spot.top}px`;
      el.style.transformOrigin = spot.origin;
      el.style.visibility = "visible";
    }
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [column, pin, layout, side, width]);
  return (
    <div
      ref={ref}
      data-comment-float={kind}
      className={kind === "preview" ? "comment-pop pointer-events-none absolute z-30" : "comment-pop absolute z-30"}
    >
      {children}
    </div>
  );
}

/** Who wrote it and when, with their avatar. */
function Byline({ comment }: { comment: NoteComment }) {
  const locale = useLocale();
  const me = useStore().user?.id ?? null;
  return (
    <div className="flex min-w-0 items-center gap-2 text-[12.5px]">
      <PinAvatar userId={comment.createdBy} />
      <span className="truncate font-semibold">{authorName(comment.createdBy, me, locale)}</span>
      <span className="shrink-0 text-muted-foreground">{formatRelativeTime(comment.updatedAt, locale)}</span>
    </div>
  );
}

const cardButton = "size-7 text-muted-foreground hover:text-foreground [&_svg]:size-3.5";

/** Where an open comment is among those on the lines next to its own: which, of how many, and the ones before and after. */
type RunSteps = { n: number; count: number; prev: number | null; next: number | null };

function runStepsOf(anchored: readonly Anchored[], id: number): RunSteps | null {
  const run = commentRuns(anchored).find((r) => r.some((a) => a.comment.id === id));
  if (!run || run.length < 2) return null;
  const k = run.findIndex((a) => a.comment.id === id);
  return { n: k + 1, count: run.length, prev: run[k - 1]?.comment.id ?? null, next: run[k + 1]?.comment.id ?? null };
}

/** ‹ › to the comments on the lines next to this one's, like the pins of a run. */
function RunNav({ steps, onGo }: { steps: RunSteps; onGo: (id: number) => void }) {
  const locale = useLocale();
  const { prev, next } = steps;
  return (
    <div className="flex items-center justify-between border-t border-[var(--app-pane-border)] px-1.5 py-1 text-[11.5px] text-muted-foreground">
      <Button variant="ghost" size="icon-sm" className={cardButton} aria-label={t("noteComments.previous", locale)} title={t("noteComments.previous", locale)} disabled={prev === null} onClick={() => prev !== null && onGo(prev)}>
        <ChevronLeftIcon />
      </Button>
      <span>{tf("noteComments.runPosition", { n: steps.n, count: steps.count }, locale)}</span>
      <Button variant="ghost" size="icon-sm" className={cardButton} aria-label={t("noteComments.next", locale)} title={t("noteComments.next", locale)} disabled={next === null} onClick={() => next !== null && onGo(next)}>
        <ChevronRightIcon />
      </Button>
    </div>
  );
}

/** A comment's card, open beside its pin: the whole comment, to read, edit, copy, take off its line or delete. */
function OpenCard({
  comment,
  noteId,
  act,
  steps,
  onGo,
  onClose,
}: {
  comment: NoteComment;
  noteId: number;
  act: NoteCommentActions;
  steps: RunSteps | null;
  onGo: (id: number) => void;
  onClose: () => void;
}) {
  const locale = useLocale();
  const [editing, setEditing] = useState(false);
  async function save(body: string) {
    await editComment(noteId, comment.id, body);
    setEditing(false);
  }
  return (
    <div
      role="group"
      aria-label={t("noteComments.cardLabel", locale)}
      className={`group ${cardShell} shadow-[var(--comment-shadow)]`}
    >
      <div className="flex items-center gap-1 pt-2 pr-1.5 pl-3">
        <div className="min-w-0 flex-1">
          <Byline comment={comment} />
        </div>
        {!editing && (
          <>
            <CommentActions comment={comment} noteId={noteId} act={act} onEdit={() => setEditing(true)} anchored />
            <span aria-hidden="true" className="mx-1 h-4 w-px bg-[var(--app-pane-border)] pointer-fine:opacity-0 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100" />
          </>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          className={cardButton}
          aria-label={t("noteComments.closeCard", locale)}
          title={t("noteComments.closeCard", locale)}
          onClick={onClose}
        >
          <XIcon />
        </Button>
      </div>
      <div className="flex flex-col gap-1 px-3 pt-1.5 pb-3">
        {editing ? (
          <CommentEditor
            initial={comment.body}
            saveLabel={t("common.save", locale)}
            onSave={save}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <CommentPreview body={comment.body} />
        )}
      </div>
      {steps && !editing && <RunNav steps={steps} onGo={onGo} />}
    </div>
  );
}

/** What the pointer's pin says before it's clicked: who, when and how it starts. */
function PinPreview({ comment }: { comment: NoteComment }) {
  return (
    <div className={`${cardShell} px-2.5 py-2 shadow-[var(--comment-preview-shadow)]`}>
      <Byline comment={comment} />
      <p className="mt-1 line-clamp-2 text-[13px] leading-[1.45] break-words text-foreground/85">{comment.body}</p>
    </div>
  );
}

type FloatingComposerProps = {
  /** The comment being written beside its line's pin (null: none, or it's in the panel). */
  opId: string | null;
  /** The text of the line it goes to. */
  line: string | null;
  nudge: number;
  onSave: (body: string) => Promise<void>;
  onCancel: () => void;
  onTextChange: (text: string) => void;
};

/** The comment being written, beside the pin of its line. */
function Composer({ line, nudge, onSave, onCancel, onTextChange }: Omit<FloatingComposerProps, "opId">) {
  const locale = useLocale();
  const me = useStore().user?.id ?? null;
  const cancel = t("common.cancel", locale);
  return (
    <div className={`${cardShell} flex flex-col gap-1.5 p-2.5 pt-1.5 pr-1.5 shadow-[var(--comment-shadow)]`}>
      <div className="flex items-center gap-2 text-[12.5px]">
        <PinAvatar userId={me} />
        <span className="flex-1 font-semibold">{t("noteComments.you", locale)}</span>
        <Button variant="ghost" size="icon-sm" className={cardButton} aria-label={cancel} title={`${cancel} (Esc)`} onClick={onCancel}>
          <XIcon />
        </Button>
      </div>
      <div className="pr-1">
        <CommentComposeField
          saveLabel={t("noteComments.add", locale)}
          label={fieldLabel(line, locale)}
          nudge={nudge}
          onSave={onSave}
          onCancel={onCancel}
          onTextChange={onTextChange}
        />
      </div>
    </div>
  );
}

type FloatsProps = {
  column: RefObject<HTMLElement | null>;
  noteId: number;
  comments: NoteComment[] | null;
  /** The comments on a line, in the order of the text (their runs are the pins' runs). */
  anchored: readonly Anchored[];
  act: NoteCommentActions;
  /** The comment whose card is open, the one whose pin the pointer is over, and a count bumped when the text moved. */
  card: { openId: number | null; hovered: number | null; layout: number; open: (id: number) => void; close: () => void };
  /** Comment mode is on: pins don't preview while a line is being picked. */
  modeOn: boolean;
  composer: FloatingComposerProps;
};

/** The cards beside the pins in a note's margin: the open comment, the pointer's preview, the one being written. */
export function NoteCommentFloats({ column, noteId, comments, anchored, act, card, modeOn, composer }: FloatsProps) {
  const { openId, hovered, layout, close } = card;
  const find = (id: number | null) => (id === null ? undefined : comments?.find((c) => c.id === id));
  const open = find(openId);
  const preview = hovered === openId || modeOn || composer.opId ? undefined : find(hovered);
  const place = { column, layout };
  const { opId, ...composing } = composer;
  return (
    <>
      {open && (
        <Floating
          key={`open-${open.id}`}
          {...place}
          pin={`.cm-comment-pin[data-comment-id="${open.id}"]`}
          side="below"
          width={320}
          kind="card"
        >
          <OpenCard comment={open} noteId={noteId} act={act} steps={runStepsOf(anchored, open.id)} onGo={card.open} onClose={close} />
        </Floating>
      )}
      {preview && (
        <Floating
          key={`preview-${preview.id}`}
          {...place}
          pin={`.cm-comment-pin[data-comment-id="${preview.id}"]`}
          side="left"
          width={260}
          kind="preview"
        >
          <PinPreview comment={preview} />
        </Floating>
      )}
      {opId !== null && (
        <Floating key={opId} {...place} pin=".cm-comment-pin-draft" side="below" width={320} kind="composer">
          <Composer {...composing} />
        </Floating>
      )}
    </>
  );
}
