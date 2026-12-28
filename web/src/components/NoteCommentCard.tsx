import { useEffect, useRef, useState, type ReactNode } from "react";
import { ClipboardCopyIcon, LinkIcon, PencilIcon, Trash2Icon, UnlinkIcon } from "lucide-react";
import type { NoteCommentActions } from "@/components/useNoteComments";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { api } from "@/lib/api";
import { formatRelativeTime } from "@/lib/dates";
import { t, tf, useLocale, type Locale } from "@/lib/i18n";
import { copyableComment } from "@/lib/note-comments";
import { actions, displayNameOf, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { NOTE_COMMENT_MAX_BYTES, type NoteComment } from "../../../shared/types.ts";

const iconButton =
  "inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground md:size-7";

function tooBig(body: string): boolean {
  return new TextEncoder().encode(body).length > NOTE_COMMENT_MAX_BYTES;
}

/** A textarea for a comment's Markdown, with Save and Cancel. */
export function CommentEditor({
  initial,
  saveLabel,
  onSave,
  onCancel,
}: {
  initial: string;
  saveLabel: string;
  onSave: (body: string) => Promise<void>;
  onCancel: () => void;
}) {
  const locale = useLocale();
  const [draft, setDraft] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const offline = useStore().status === "offline";

  async function save() {
    if (!draft.trim() || pending) return;
    if (tooBig(draft)) return setError(t("noteComments.tooBig", locale));
    setPending(true);
    setError("");
    try {
      await onSave(draft);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.saveError", locale));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <textarea
        autoFocus
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void save();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
        rows={6}
        spellCheck={false}
        placeholder={t("noteComments.placeholder", locale)}
        aria-label={t("noteComments.placeholder", locale)}
        className="min-h-24 w-full resize-y rounded-lg border border-input bg-background px-2.5 py-2 font-mono text-[16px] leading-snug outline-none placeholder:font-sans placeholder:text-muted-foreground focus:border-ring md:text-[12.5px]"
      />
      {offline && <p className="text-xs text-muted-foreground">{t("noteComments.offline", locale)}</p>}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-1.5">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t("common.cancel", locale)}
        </Button>
        <Button size="sm" disabled={pending || offline || !draft.trim()} onClick={() => void save()}>
          {saveLabel}
        </Button>
      </div>
    </div>
  );
}

/** The comment's text, cut to a few lines until asked for all of it. */
function CommentPreview({ body }: { body: string }) {
  const locale = useLocale();
  const [expanded, setExpanded] = useState(false);
  const long = body.length > 600 || body.split("\n").length > 12;
  return (
    <>
      <pre
        className={cn(
          "overflow-x-auto rounded-lg bg-muted/60 px-2.5 py-2 font-mono text-[12.5px] leading-snug whitespace-pre-wrap break-words md:text-[12px]",
          long && !expanded && "max-h-48 overflow-y-hidden",
        )}
      >
        {body}
      </pre>
      {long && (
        <button type="button" onClick={() => setExpanded(!expanded)} className="self-start px-0.5 text-[12px] text-muted-foreground hover:text-foreground">
          {t(expanded ? "noteComments.showLess" : "noteComments.showMore", locale)}
        </button>
      )}
    </>
  );
}

function IconAction({ label, title, onClick, disabled, children }: { label: string; title?: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      className={cn(iconButton, "disabled:pointer-events-none disabled:opacity-40")}
      disabled={disabled}
      aria-label={label}
      title={title ?? label}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

async function removeComment(noteId: number, id: number, locale: Locale) {
  try {
    await api("DELETE", `/api/notes/${noteId}/comments/${id}`);
    actions.invalidateNoteComments();
    toast(t("noteComments.deleted", locale), {
      action: {
        label: t("common.undo", locale),
        onAction: () =>
          void api("POST", `/api/notes/${noteId}/comments/${id}/restore`).then(
            () => actions.invalidateNoteComments(),
            () => toast.error(t("common.saveError", locale)),
          ),
      },
    });
  } catch {
    toast.error(t("common.saveError", locale));
  }
}

type CardProps = {
  comment: NoteComment;
  /** The line it's anchored to, or null when it's loose. */
  label: string | null;
  noteId: number;
  focused: boolean;
  canAttach: boolean;
  act: NoteCommentActions;
};

/** Who changed the comment last and when, then copy, edit, attach or detach, and delete. */
function CommentToolbar({ comment, label, noteId, canAttach, act, onEdit }: Omit<CardProps, "focused"> & { onEdit: () => void }) {
  const locale = useLocale();
  const by = comment.updatedVia
    ? tf("noteComments.byVia", { name: displayNameOf(comment.updatedBy), via: comment.updatedVia }, locale)
    : displayNameOf(comment.updatedBy);
  const copy = () => void navigator.clipboard.writeText(copyableComment(comment.body)).then(() => toast.success(t("notes.copied", locale)));
  return (
    <div className="flex items-center gap-0.5">
      <span className="min-w-0 flex-1 truncate px-0.5 text-[11.5px] text-muted-foreground">
        {by} · {formatRelativeTime(comment.updatedAt, locale)}
      </span>
      <IconAction label={t("noteComments.copy", locale)} onClick={copy}>
        <ClipboardCopyIcon aria-hidden="true" className="size-3.5" />
      </IconAction>
      <IconAction label={t("noteComments.edit", locale)} onClick={onEdit}>
        <PencilIcon aria-hidden="true" className="size-3.5" />
      </IconAction>
      {label !== null ? (
        <IconAction label={t("noteComments.detach", locale)} onClick={() => act.detach(comment.id)}>
          <UnlinkIcon aria-hidden="true" className="size-3.5" />
        </IconAction>
      ) : (
        <IconAction
          label={t("noteComments.attach", locale)}
          title={t(canAttach ? "noteComments.attach" : "noteComments.attachHint", locale)}
          disabled={!canAttach}
          onClick={() => act.attach(comment.id)}
        >
          <LinkIcon aria-hidden="true" className="size-3.5" />
        </IconAction>
      )}
      <IconAction label={t("noteComments.delete", locale)} onClick={() => void removeComment(noteId, comment.id, locale)}>
        <Trash2Icon aria-hidden="true" className="size-3.5" />
      </IconAction>
    </div>
  );
}

export function CommentCard(props: CardProps) {
  const { comment, label, noteId, focused, act } = props;
  const locale = useLocale();
  const [editing, setEditing] = useState(false);
  const ref = useRef<HTMLLIElement>(null);

  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [focused]);

  async function edit(body: string) {
    await api("PATCH", `/api/notes/${noteId}/comments/${comment.id}`, { body });
    setEditing(false);
    actions.invalidateNoteComments();
  }

  return (
    <li
      ref={ref}
      data-comment={comment.id}
      className={cn(
        "flex min-w-0 flex-col gap-1.5 rounded-xl border border-transparent px-2 py-2",
        focused ? "border-[var(--app-tint,#2563eb)]/40 bg-muted/40" : "md:hover:bg-muted/30",
      )}
    >
      {label !== null && (
        <button
          type="button"
          onClick={() => act.reveal(comment.id)}
          title={t("noteComments.reveal", locale)}
          className="truncate text-left text-[13px] font-medium text-foreground hover:underline md:text-[12.5px]"
        >
          {label || t("noteComments.emptyLine", locale)}
        </button>
      )}
      {editing ? (
        <CommentEditor initial={comment.body} saveLabel={t("common.save", locale)} onSave={edit} onCancel={() => setEditing(false)} />
      ) : (
        <>
          <CommentPreview body={comment.body} />
          <CommentToolbar {...props} onEdit={() => setEditing(true)} />
        </>
      )}
    </li>
  );
}
