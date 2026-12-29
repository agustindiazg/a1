import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { XIcon } from "lucide-react";
import { CommentEditor, CommentMenu, CommentPreview, copyComment, editComment } from "@/components/NoteCommentCard";
import { fieldLabel } from "@/components/NoteCommentsPanel";
import type { NoteCommentActions } from "@/components/useNoteComments";
import { Button } from "@/components/ui/button";
import { UserAvatar } from "@/components/ui/user-avatar";
import { formatRelativeTime } from "@/lib/dates";
import { t, useLocale } from "@/lib/i18n";
import { displayNameOf, profileOf, useStore } from "@/lib/store";
import type { NoteComment } from "../../../shared/types.ts";

const cardShell =
  "overflow-hidden rounded-xl border border-[var(--app-pane-border)] bg-[var(--app-surface)] shadow-[0_10px_34px_rgba(0,0,0,0.16)]";

type FloatingProps = {
  /** The text column the cards are placed in (positioned, so they scroll with the text). */
  column: RefObject<HTMLElement | null>;
  /** Finds the pin it goes beside, inside `column`; nothing shows while there's none. */
  pin: string;
  /** Bumped when the text moved: measure again. */
  layout: number;
  /** "below" the pin, its right edge at the pin's; "left" of it (a preview), or below where there's no room. */
  side: "below" | "left";
  width: number;
  kind: string;
  children: ReactNode;
};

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
      const leftOfPin = p.left - c.left - w - 10;
      const beside = side === "left" && leftOfPin >= 8;
      el.style.width = `${w}px`;
      el.style.left = `${beside ? leftOfPin : Math.min(Math.max(p.right - c.left - w, 8), c.width - w - 8)}px`;
      el.style.top = `${beside ? p.top - c.top - 6 : p.bottom - c.top + 8}px`;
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
      className={kind === "preview" ? "pointer-events-none absolute z-30" : "absolute z-30"}
    >
      {children}
    </div>
  );
}

/** Who wrote it and when, with their avatar. */
function Byline({ comment }: { comment: NoteComment }) {
  const locale = useLocale();
  return (
    <div className="flex min-w-0 items-center gap-2 text-[12.5px]">
      <UserAvatar user={profileOf(comment.createdBy)} size="xs" className="size-5 text-[8px]" />
      <span className="truncate font-semibold">{displayNameOf(comment.createdBy)}</span>
      <span className="shrink-0 text-muted-foreground">{formatRelativeTime(comment.updatedAt, locale)}</span>
    </div>
  );
}

/** A comment's card, open beside its pin: the whole comment, to read, edit, copy, take off its line or delete. */
function OpenCard({
  comment,
  noteId,
  act,
  onClose,
}: {
  comment: NoteComment;
  noteId: number;
  act: NoteCommentActions;
  onClose: () => void;
}) {
  const locale = useLocale();
  const [editing, setEditing] = useState(false);
  async function save(body: string) {
    await editComment(noteId, comment.id, body);
    setEditing(false);
  }
  return (
    <div role="group" aria-label={t("noteComments.cardLabel", locale)} className={`group ${cardShell}`}>
      <div className="flex items-center gap-1 pt-2 pr-1.5 pl-3">
        <div className="min-w-0 flex-1">
          <Byline comment={comment} />
        </div>
        <CommentMenu
          comment={comment}
          label=""
          noteId={noteId}
          canAttach={false}
          act={act}
          onEdit={() => setEditing(true)}
        />
        <Button variant="ghost" size="icon-sm" aria-label={t("noteComments.closeCard", locale)} onClick={onClose}>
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
      {!editing && (
        <div className="flex gap-1 border-t border-[var(--app-pane-border)] px-1.5 py-1.5">
          <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
            {t("noteComments.edit", locale)}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => copyComment(comment, locale)}>
            {t("noteComments.copy", locale)}
          </Button>
        </div>
      )}
    </div>
  );
}

/** What the pointer's pin says before it's clicked: who, when and how it starts. */
function PinPreview({ comment }: { comment: NoteComment }) {
  return (
    <div className={`${cardShell} px-2.5 py-2 shadow-[0_4px_18px_rgba(0,0,0,0.14)]`}>
      <Byline comment={comment} />
      <p className="mt-1 line-clamp-2 text-[13px] leading-snug text-foreground/85">{comment.body}</p>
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
  const me = useStore().user;
  return (
    <div className={`${cardShell} flex flex-col gap-2 p-2.5`}>
      <div className="flex items-center gap-2 text-[12.5px]">
        <UserAvatar user={me ?? undefined} size="xs" className="size-5 text-[8px]" />
        <span className="font-semibold">{me ? displayNameOf(me.id) : ""}</span>
      </div>
      <CommentEditor
        initial=""
        rows={3}
        saveLabel={t("noteComments.add", locale)}
        label={fieldLabel(line, locale)}
        showKeys
        nudge={nudge}
        onSave={onSave}
        onCancel={onCancel}
        onTextChange={onTextChange}
      />
    </div>
  );
}

type FloatsProps = {
  column: RefObject<HTMLElement | null>;
  noteId: number;
  comments: NoteComment[] | null;
  act: NoteCommentActions;
  /** The comment whose card is open, the one whose pin the pointer is over, and a count bumped when the text moved. */
  card: { openId: number | null; hovered: number | null; layout: number; close: () => void };
  /** Comment mode is on: pins don't preview while a line is being picked. */
  modeOn: boolean;
  composer: FloatingComposerProps;
};

/** The cards beside the pins in a note's margin: the open comment, the pointer's preview, the one being written. */
export function NoteCommentFloats({ column, noteId, comments, act, card, modeOn, composer }: FloatsProps) {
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
          width={300}
          kind="card"
        >
          <OpenCard comment={open} noteId={noteId} act={act} onClose={close} />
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
