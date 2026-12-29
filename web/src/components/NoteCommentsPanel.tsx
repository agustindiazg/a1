import { createPortal } from "react-dom";
import { CornerDownRightIcon, MessageSquarePlusIcon, MessageSquareTextIcon, PencilIcon, XIcon } from "lucide-react";
import { COMMENT_LINE_KEYS, CommentCard, CommentEditor } from "@/components/NoteCommentCard";
import { NoteSidePanel } from "@/components/NoteSidePanel";
import type { CommentDraft, NoteCommentActions } from "@/components/useNoteComments";
import { buttonVariants } from "@/components/ui/button";
import { t, tf, useLocale, type Locale } from "@/lib/i18n";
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
  /** The line the cursor is on (where a loose comment can be attached), null before the editor is ready. */
  target: CommentTarget | null;
  /** The comment being written in the panel, if one is. */
  draft: CommentDraft | null;
  /** Bumped when the comment being written is asked to be saved or dropped first. */
  nudge: number;
  /** The comment to bring into view (its 💬 was clicked). */
  focused: number | null;
  noteId: number;
  act: NoteCommentActions;
  /** Comment mode is on, and what turns it on (see useCommentMode). */
  modeOn: boolean;
  enterMode: () => void;
  /** A touch screen: "tap", not "click". */
  touch: boolean;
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
        {count > 0 && <span className="ios-glass-count">{count}</span>}
      </button>
    );
  }
  return (
    <button
      type="button"
      aria-label={label}
      aria-expanded={open}
      title={`${label} (${tf("noteComments.shortcut", { keys: COMMENT_LINE_KEYS }, locale)})`}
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

const sectionHeading = "px-2.5 pt-1 text-[11.5px] font-semibold text-muted-foreground";

/** The form's name for screen readers: which line the comment goes to, when it has one. */
function fieldLabel(line: string | null, locale: Locale): string {
  const text = line === null ? "" : anchorLabel(line);
  return text ? tf("noteComments.fieldFor", { line: text }, locale) : t("noteComments.placeholder", locale);
}

/** Where the comment being written in the panel goes: the cursor's line (which can be dropped), or none. */
function DraftAnchor({ line, act }: { line: string | null; act: NoteCommentActions }) {
  const locale = useLocale();
  if (line === null) return <span className="block min-h-5 truncate px-0.5 text-[12px] leading-5 text-muted-foreground">{t("noteComments.loose", locale)}</span>;
  return (
    <span className="flex min-w-0 items-center gap-0.5 px-0.5 text-[12px] text-muted-foreground" title={t("noteComments.goesTo", locale)}>
      <CornerDownRightIcon aria-hidden="true" className="size-3 shrink-0" />
      <span className="truncate">{anchorLabel(line) || t("noteComments.emptyLine", locale)}</span>
      <button
        type="button"
        onClick={act.unanchorDraft}
        aria-label={t("noteComments.saveLoose", locale)}
        title={t("noteComments.saveLoose", locale)}
        className="inline-flex size-5 shrink-0 items-center justify-center rounded hover:bg-muted hover:text-foreground"
      >
        <XIcon aria-hidden="true" className="size-3" />
      </button>
    </span>
  );
}

const panelAction =
  "flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-muted-foreground hover:bg-muted/40 hover:text-foreground";

/** "Comment a line" (comment mode) and "Write a comment" here, or the form for it: for the cursor's line unless dropped. */
function PanelCompose({ draft, nudge, act, modeOn, enterMode }: Pick<PanelProps, "draft" | "nudge" | "act" | "modeOn" | "enterMode">) {
  const locale = useLocale();
  if (draft) {
    return (
      <div key={draft.opId} className="mx-0.5 flex flex-col gap-1.5 rounded-xl border border-[var(--app-pane-border)] bg-background p-2">
        <DraftAnchor line={draft.line} act={act} />
        <CommentEditor
          initial=""
          rows={3}
          saveLabel={t("noteComments.add", locale)}
          label={fieldLabel(draft.line, locale)}
          nudge={nudge}
          onSave={act.create}
          onCancel={act.cancelCompose}
          onTextChange={act.typed}
        />
      </div>
    );
  }
  return (
    <div className="flex flex-col">
      {!modeOn && (
        <button type="button" onClick={enterMode} className={cn(panelAction, "text-foreground")}>
          <MessageSquarePlusIcon aria-hidden="true" className="size-4 shrink-0 text-[var(--app-tint,#2563eb)]" />
          {t("noteComments.mode", locale)}
        </button>
      )}
      <button type="button" onClick={act.composeInPanel} data-note-comment-new="" className={panelAction}>
        <PencilIcon aria-hidden="true" className="size-4 shrink-0" />
        {t("noteComments.new", locale)}
      </button>
    </div>
  );
}

type SectionItem = { comment: NoteComment; label: string | null };

/** A list of comments, under a heading when there's more than one kind to tell apart. */
function CommentSection({ title, items, canAttach, noteId, focused, act }: { title: string | null; items: SectionItem[]; canAttach: boolean } & Pick<PanelProps, "noteId" | "focused" | "act">) {
  if (items.length === 0) return null;
  return (
    <section aria-label={title ?? undefined} className="flex flex-col gap-0.5">
      {title && <h3 className={sectionHeading}>{title}</h3>}
      <ul className="flex flex-col gap-0.5">
        {items.map(({ comment, label }) => (
          <CommentCard key={comment.id} comment={comment} label={label} noteId={noteId} focused={focused === comment.id} canAttach={canAttach} act={act} />
        ))}
      </ul>
    </section>
  );
}

/** What the panel says when the note has no comments: how to add one, or (in comment mode) to pick a line. */
function emptyText(modeOn: boolean, touch: boolean, locale: Locale): string {
  if (modeOn) return t("noteComments.emptyMode", locale);
  return touch ? t("noteComments.emptyTouch", locale) : tf("noteComments.empty", { keys: COMMENT_LINE_KEYS }, locale);
}

function NoteCommentsContent({ groups, failed, target, draft, nudge, focused, noteId, act, modeOn, enterMode, touch }: Omit<PanelProps, "open" | "onOpenChange">) {
  const locale = useLocale();
  const shared = { noteId, focused, act };
  // Headings only tell comments on a line from loose ones: with no loose ones they'd be noise.
  const split = groups.loose.length > 0;
  return (
    <div className="flex min-h-0 flex-col gap-3">
      <PanelCompose draft={draft} nudge={nudge} act={act} modeOn={modeOn} enterMode={enterMode} />
      {failed && (
        <p role="status" className="px-2.5 text-[13px] leading-snug text-muted-foreground">
          {t("noteComments.loadError", locale)}{" "}
          <button type="button" className="underline" onClick={() => actions.invalidateNoteComments()}>
            {t("links.retry", locale)}
          </button>
        </p>
      )}
      {groups.count === 0 && !failed && !draft && <p className="px-2.5 text-[13px] leading-snug text-muted-foreground">{emptyText(modeOn, touch, locale)}</p>}
      <CommentSection title={split ? t("noteComments.inText", locale) : null} items={groups.anchored} canAttach={false} {...shared} />
      <CommentSection
        title={t("noteComments.loose", locale)}
        items={groups.loose.map((comment) => ({ comment, label: null }))}
        canAttach={target?.canComment === true}
        {...shared}
      />
    </div>
  );
}

/** The comment being written, right under its line in the note (the editor places `host` there). */
export function NoteCommentComposer({
  host,
  opId,
  line,
  nudge,
  onSave,
  onCancel,
  onTextChange,
}: {
  host: HTMLElement;
  opId: string | null;
  /** The text of the line it goes under. */
  line: string | null;
  nudge: number;
  onSave: (body: string) => Promise<void>;
  onCancel: () => void;
  onTextChange: (text: string) => void;
}) {
  const locale = useLocale();
  if (opId === null) return null;
  return createPortal(
    <div key={opId} className="rounded-xl border border-[var(--app-pane-border)] bg-[var(--app-surface)] p-2 shadow-sm">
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
    </div>,
    host,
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
