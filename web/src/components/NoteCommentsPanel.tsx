import { MessageSquarePlusIcon, MessageSquareTextIcon } from "lucide-react";
import { CommentCard, CommentEditor } from "@/components/NoteCommentCard";
import { NoteSidePanel } from "@/components/NoteSidePanel";
import type { NoteCommentActions } from "@/components/useNoteComments";
import { Button, buttonVariants } from "@/components/ui/button";
import { t, tf, useLocale } from "@/lib/i18n";
import { anchorLabel, type NoteCommentGroups } from "@/lib/note-comments";
import type { CommentTarget } from "@/lib/note-editor-comments";
import { actions } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { NoteComment } from "../../../shared/types.ts";

type PanelProps = {
  groups: NoteCommentGroups;
  failed: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The line the cursor is on, null before the editor is ready. */
  target: CommentTarget | null;
  composing: boolean;
  /** The comment to bring into view (its 💬 was clicked). */
  focused: number | null;
  noteId: number;
  act: NoteCommentActions;
};

/** The header button that shows and hides a note's comments, with how many it has. */
export function NoteCommentsButton({
  count,
  open,
  onToggle,
  glass = false,
  className,
}: {
  count: number;
  open: boolean;
  onToggle: () => void;
  glass?: boolean;
  className?: string;
}) {
  const locale = useLocale();
  const label = t("noteComments.title", locale);
  if (glass) {
    return (
      <button
        type="button"
        aria-label={`${label}${count ? ` (${count})` : ""}`}
        aria-expanded={open}
        data-note-comments-toggle=""
        onClick={onToggle}
        className="ios-glass-icon-btn"
      >
        <MessageSquareTextIcon aria-hidden="true" />
      </button>
    );
  }
  return (
    <button
      type="button"
      aria-label={label}
      aria-expanded={open}
      title={`${label} (${tf("noteComments.shortcut", { keys: SHORTCUT }, locale)})`}
      data-note-comments-toggle=""
      onClick={onToggle}
      className={cn(
        buttonVariants({ variant: "ghost", size: "sm" }),
        "inline-flex h-8 items-center justify-center gap-1.5 px-2 text-muted-foreground",
        open && "bg-muted text-foreground",
        className,
      )}
    >
      <MessageSquareTextIcon aria-hidden="true" className="size-4" />
      {count > 0 && <span className="text-[12.5px] tabular-nums">{count}</span>}
    </button>
  );
}

const SHORTCUT = typeof navigator !== "undefined" && /Mac|iP(hone|ad)/.test(navigator.userAgent) ? "⌥⌘M" : "Ctrl+Alt+M";

const sectionHeading = "px-2 text-[11.5px] font-semibold tracking-wide text-muted-foreground uppercase";
/** "Comment “line”" for the cursor's line, or the editor for the comment being written. */
function ComposeArea({ target, composing, act }: Pick<PanelProps, "target" | "composing" | "act">) {
  const locale = useLocale();
  if (composing) return <CommentEditor initial="" saveLabel={t("noteComments.add", locale)} onSave={act.create} onCancel={act.cancelCompose} />;
  const canComment = target?.canComment === true;
  return (
    <>
      <Button variant="outline" size="sm" disabled={!canComment} onClick={act.compose} className="justify-start gap-2" data-note-comment-line="">
        <MessageSquarePlusIcon aria-hidden="true" />
        <span className="min-w-0 truncate">
          {canComment ? tf("noteComments.commentLine", { line: anchorLabel(target.text) }, locale) : t("noteComments.commentLineIdle", locale)}
        </span>
      </Button>
      {!canComment && <p className="text-[12px] leading-snug text-muted-foreground">{t("noteComments.hint", locale)}</p>}
    </>
  );
}

type SectionItem = { comment: NoteComment; label: string | null };

function CommentSection({ title, items, canAttach, noteId, focused, act }: { title: string; items: SectionItem[]; canAttach: boolean } & Pick<PanelProps, "noteId" | "focused" | "act">) {
  if (items.length === 0) return null;
  return (
    <section aria-label={title} className="flex flex-col gap-1">
      <h3 className={sectionHeading}>{title}</h3>
      <ul className="flex flex-col gap-1">
        {items.map(({ comment, label }) => (
          <CommentCard key={comment.id} comment={comment} label={label} noteId={noteId} focused={focused === comment.id} canAttach={canAttach} act={act} />
        ))}
      </ul>
    </section>
  );
}

function NoteCommentsContent({ groups, failed, target, composing, focused, noteId, act }: Omit<PanelProps, "open" | "onOpenChange">) {
  const locale = useLocale();
  const shared = { noteId, focused, act };
  return (
    <div className="flex min-h-0 flex-col gap-4">
      <div className="flex flex-col gap-2 px-2">
        <ComposeArea target={target} composing={composing} act={act} />
      </div>
      {failed && (
        <p role="status" className="px-2 text-[13px] leading-snug text-muted-foreground">
          {t("noteComments.loadError", locale)}{" "}
          <button type="button" className="underline" onClick={() => actions.invalidateNoteComments()}>
            {t("links.retry", locale)}
          </button>
        </p>
      )}
      {groups.count === 0 && !failed && !composing && <p className="px-2 text-[13px] leading-snug text-muted-foreground">{t("noteComments.empty", locale)}</p>}
      <CommentSection title={t("noteComments.inText", locale)} items={groups.anchored} canAttach={false} {...shared} />
      <CommentSection
        title={t("noteComments.loose", locale)}
        items={groups.loose.map((comment) => ({ comment, label: null }))}
        canAttach={target?.canComment === true}
        {...shared}
      />
    </div>
  );
}

/** A note's comments, beside its text (see NoteSidePanel for where it shows). */
export function NoteCommentsPanel({ open, onOpenChange, ...content }: PanelProps) {
  const locale = useLocale();
  return (
    <NoteSidePanel
      kind="comments"
      title={t("noteComments.title", locale)}
      closeLabel={t("noteComments.close", locale)}
      open={open}
      onOpenChange={onOpenChange}
    >
      <NoteCommentsContent {...content} />
    </NoteSidePanel>
  );
}
