import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { ArrowUpIcon, ClipboardCopyIcon, CornerDownRightIcon, LinkIcon, PencilIcon, Trash2Icon, UnlinkIcon } from "lucide-react";
import { pinFor } from "@/components/useCommentPins";
import type { NoteCommentActions } from "@/components/useNoteComments";
import { Button, buttonVariants } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { api } from "@/lib/api";
import { formatRelativeTime } from "@/lib/dates";
import { t, tf, useLocale, type Locale } from "@/lib/i18n";
import { copyableComment } from "@/lib/note-comments";
import { actions, displayNameOf, profileOf, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { NOTE_COMMENT_MAX_BYTES, type NoteComment } from "../../../shared/types.ts";

function tooBig(body: string): boolean {
  return new TextEncoder().encode(body).length > NOTE_COMMENT_MAX_BYTES;
}

const apple = typeof navigator !== "undefined" && /Mac|iP(hone|ad)/.test(navigator.userAgent);
/** The shortcut that comments the cursor's line (see commentEditing). */
export const COMMENT_LINE_KEYS = apple ? "⌥⌘M" : "Ctrl+Alt+M";
const SAVE_KEYS = apple ? "⌘⏎" : "Ctrl+Enter";

type CommentEditorProps = {
  initial: string;
  saveLabel: string;
  onSave: (body: string) => Promise<void>;
  onCancel: () => void;
  rows?: number;
  /** Names the field for screen readers. */
  label?: string;
  /** Bumped when something asks this comment to be saved or dropped first: it shakes and says so. */
  nudge?: number;
  onTextChange?: (text: string) => void;
};

/** Shakes `root` and puts the keyboard back in its field each time `nudge` goes up. */
function useNudge(root: RefObject<HTMLDivElement | null>, nudge: number) {
  useEffect(() => {
    if (!nudge) return;
    root.current?.animate([{ transform: "translateX(0)" }, { transform: "translateX(-5px)" }, { transform: "translateX(5px)" }, { transform: "translateX(0)" }], { duration: 240 });
    root.current?.querySelector("textarea")?.focus();
  }, [root, nudge]);
}

/** What the form says under its field: offline, finish this one first, or why saving failed. */
function EditorNotes({ offline, nudged, error }: { offline: boolean; nudged: boolean; error: string }) {
  const locale = useLocale();
  return (
    <>
      {offline && <p className="text-xs text-muted-foreground">{t("noteComments.offline", locale)}</p>}
      {nudged && (
        <p role="status" className="text-xs text-muted-foreground">
          {t("noteComments.finishFirst", locale)}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </>
  );
}

/** ⌘⏎ (Ctrl+Enter) saves; Esc cancels, and goes no further (comment mode takes the next one). */
function editorKey(event: KeyboardEvent<HTMLTextAreaElement>, save: () => Promise<void>, cancel: () => void) {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    void save();
  } else if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    cancel();
  }
}

/** A comment's text as it's written, and saving it: refused while it's empty, too big, offline or already saving. */
function useCommentDraft(initial: string, onSave: (body: string) => Promise<void>) {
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
  return { draft, setDraft, error, offline, save, blocked: pending || offline || !draft.trim() };
}

/** A textarea for a comment's Markdown, with Save and Cancel. */
export function CommentEditor({ initial, saveLabel, onSave, onCancel, rows = 6, label, nudge = 0, onTextChange }: CommentEditorProps) {
  const locale = useLocale();
  const root = useRef<HTMLDivElement>(null);
  useNudge(root, nudge);
  const { draft, setDraft, error, offline, save, blocked } = useCommentDraft(initial, onSave);
  return (
    <div ref={root} className="flex flex-col gap-1.5">
      <textarea
        autoFocus
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          onTextChange?.(event.target.value);
        }}
        onKeyDown={(event) => editorKey(event, save, onCancel)}
        rows={rows}
        spellCheck={false}
        placeholder={t("noteComments.placeholder", locale)}
        aria-label={label ?? t("noteComments.placeholder", locale)}
        className="min-h-16 w-full resize-y rounded-lg border border-input bg-background px-2.5 py-2 text-[16px] leading-[1.5] outline-none placeholder:text-muted-foreground focus:border-ring md:text-[13.5px]"
      />
      <EditorNotes offline={offline} nudged={nudge > 0} error={error} />
      <div className="flex items-center justify-end gap-1.5">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t("common.cancel", locale)}
        </Button>
        <Button size="sm" disabled={blocked} onClick={() => void save()}>
          {saveLabel}
        </Button>
      </div>
    </div>
  );
}

/**
 * A new comment, written the way Figma writes one: a field that grows with its text and a round send
 * button inside it, lit once there's something to send. ⌘⏎ (Ctrl+Enter) sends; Esc drops it.
 */
export function CommentComposeField({ saveLabel, onSave, onCancel, rows = 1, label, nudge = 0, onTextChange }: Omit<CommentEditorProps, "initial">) {
  const locale = useLocale();
  const root = useRef<HTMLDivElement>(null);
  useNudge(root, nudge);
  const { draft, setDraft, error, offline, save, blocked } = useCommentDraft("", onSave);
  function change(event: ChangeEvent<HTMLTextAreaElement>) {
    const field = event.target;
    setDraft(field.value);
    onTextChange?.(field.value);
    field.style.height = "auto";
    field.style.height = `${Math.min(field.scrollHeight, 240)}px`;
  }
  return (
    <div ref={root} className="flex flex-col gap-1.5">
      <div className="relative rounded-lg border border-input bg-background focus-within:border-ring">
        <textarea
          autoFocus
          value={draft}
          onChange={change}
          onKeyDown={(event) => editorKey(event, save, onCancel)}
          rows={rows}
          spellCheck={false}
          placeholder={t("noteComments.placeholder", locale)}
          aria-label={label ?? t("noteComments.placeholder", locale)}
          className="block max-h-60 min-h-9 w-full resize-none bg-transparent py-1.5 pr-10 pl-2.5 text-[16px] leading-[1.5] outline-none placeholder:text-muted-foreground md:text-[13.5px]"
        />
        {/* A plain button: ui-sdk's own button styles would paint over the tint. */}
        <button
          type="button"
          aria-label={saveLabel}
          title={`${saveLabel} (${SAVE_KEYS})`}
          disabled={blocked}
          onClick={() => void save()}
          className={cn(
            buttonVariants({ variant: "ghost", size: "icon-sm" }),
            "absolute right-1 bottom-1 inline-flex size-7 items-center justify-center rounded-full",
            blocked
              ? "bg-muted text-muted-foreground disabled:opacity-100"
              : "bg-[var(--app-tint,#2563eb)] text-[var(--comment-pin-own-ink,#fff)] hover:bg-[var(--app-tint,#2563eb)] hover:brightness-110",
          )}
        >
          <ArrowUpIcon aria-hidden="true" />
        </button>
      </div>
      <EditorNotes offline={offline} nudged={nudge > 0} error={error} />
    </div>
  );
}

/** Payloads, logs and code read better in a fixed width; a one-line remark doesn't. */
function looksLikeCode(body: string): boolean {
  return body.trim().includes("\n") || /^\s*[{[<]/.test(body);
}

/** The comment's text, cut to a few lines until asked for all of it. */
export function CommentPreview({ body }: { body: string }) {
  const locale = useLocale();
  const [expanded, setExpanded] = useState(false);
  const long = body.length > 600 || body.split("\n").length > 12;
  return (
    <>
      <pre
        className={cn(
          "overflow-x-auto break-words whitespace-pre-wrap",
          looksLikeCode(body) ? "rounded-md bg-[var(--comment-code)] px-2.5 py-2 font-mono text-[12px] leading-[1.5]" : "font-sans text-[13.5px] leading-[1.5]",
          // Cut off with a fade, so it reads as more to come rather than the end.
          long && !expanded && "max-h-48 overflow-y-hidden [mask-image:linear-gradient(to_bottom,black_75%,transparent)]",
        )}
      >
        {body}
      </pre>
      {long && (
        <button type="button" onClick={() => setExpanded(!expanded)} className="self-start text-[12px] text-muted-foreground hover:text-foreground">
          {t(expanded ? "noteComments.showLess" : "noteComments.showMore", locale)}
        </button>
      )}
    </>
  );
}

/** Who wrote a comment, as it reads on its card: "You" for your own. */
export function authorName(userId: number | null, me: number | null, locale: Locale): string {
  return userId !== null && userId === me ? t("noteComments.you", locale) : displayNameOf(userId);
}

/** An author's avatar in the colour of their pins: their photo, or their initials on it. */
export function PinAvatar({ userId, size = 20 }: { userId: number | null; size?: 16 | 20 }) {
  const locale = useLocale();
  const me = useStore().user?.id ?? null;
  const pin = pinFor(userId, me, locale, profileOf(userId));
  return (
    <span
      aria-hidden="true"
      style={{ backgroundColor: pin.color, color: pin.ink }}
      className={cn("relative grid shrink-0 place-items-center overflow-hidden rounded-full font-bold", size === 20 ? "size-5 text-[9px]" : "size-4 text-[7.5px]")}
    >
      {pin.initials}
      {pin.photo && <img src={pin.photo} alt="" className="absolute inset-0 size-full object-cover" onError={(e) => e.currentTarget.remove()} />}
    </span>
  );
}

/** Deletes a comment, with an undo in its toast. */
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

/** Saves an edit to a comment's text. */
export async function editComment(noteId: number, id: number, body: string) {
  await api("PATCH", `/api/notes/${noteId}/comments/${id}`, { body });
  actions.invalidateNoteComments();
}

/** Copies a comment's text (without the fence it was pasted in), and says so. */
function copyComment(comment: NoteComment, locale: Locale) {
  void navigator.clipboard.writeText(copyableComment(comment.body)).then(() => toast.success(t("notes.copied", locale)));
}

const actionButton = "size-7 text-muted-foreground hover:text-foreground [&_svg]:size-3.5";

/** One of a comment's actions: an icon, named by its tooltip. */
function CommentAction({ label, onClick, danger = false, disabled = false, children }: { label: string; onClick: () => void; danger?: boolean; disabled?: boolean; children: ReactNode }) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className={cn(actionButton, danger && "hover:bg-destructive/10 hover:text-destructive")}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

type ActionsProps = {
  comment: NoteComment;
  noteId: number;
  act: NoteCommentActions;
  onEdit: () => void;
  /** Whether it's on a line (it can be taken off) or loose (it can go to the cursor's line, when that's free). */
  anchored: boolean;
  canAttach?: boolean;
};

/**
 * A comment's actions in one row of icons: copy, edit, take off its line (or put it on the cursor's) and
 * delete. Where there's a pointer they show once it's over the comment (`group`) or the keyboard is in it.
 */
export function CommentActions({ comment, noteId, act, onEdit, anchored, canAttach = false }: ActionsProps) {
  const locale = useLocale();
  return (
    <div className="flex shrink-0 items-center transition-opacity duration-150 pointer-fine:opacity-0 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100">
      <CommentAction label={t("noteComments.copy", locale)} onClick={() => copyComment(comment, locale)}>
        <ClipboardCopyIcon />
      </CommentAction>
      <CommentAction label={t("noteComments.edit", locale)} onClick={onEdit}>
        <PencilIcon />
      </CommentAction>
      {anchored ? (
        <CommentAction label={t("noteComments.detach", locale)} onClick={() => act.detach(comment.id)}>
          <UnlinkIcon />
        </CommentAction>
      ) : (
        <CommentAction label={t(canAttach ? "noteComments.attach" : "noteComments.attachHint", locale)} disabled={!canAttach} onClick={() => act.attach(comment.id)}>
          <LinkIcon />
        </CommentAction>
      )}
      <CommentAction label={t("noteComments.delete", locale)} danger onClick={() => void removeComment(noteId, comment.id, locale)}>
        <Trash2Icon />
      </CommentAction>
    </div>
  );
}

/** The line it's on (which takes you there), the comment, and who changed it last and when. */
export function CommentCard(props: CardProps) {
  const { comment, label, noteId, focused, act } = props;
  const locale = useLocale();
  const [editing, setEditing] = useState(false);
  const ref = useRef<HTMLLIElement>(null);
  const me = useStore().user?.id ?? null;
  const by = comment.updatedVia
    ? tf("noteComments.byVia", { name: authorName(comment.updatedBy, me, locale), via: comment.updatedVia }, locale)
    : authorName(comment.updatedBy, me, locale);

  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [focused]);

  async function edit(body: string) {
    await editComment(noteId, comment.id, body);
    setEditing(false);
  }

  return (
    <li
      ref={ref}
      data-comment={comment.id}
      className={cn("group flex min-w-0 flex-col gap-1 rounded-xl px-2.5 py-2", focused ? "bg-muted/60" : "md:hover:bg-muted/35")}
    >
      {label !== null && (
        <button
          type="button"
          onClick={() => act.reveal(comment.id)}
          title={t("noteComments.reveal", locale)}
          className="flex min-w-0 max-w-full items-center gap-1 self-start text-left text-[12px] text-[var(--app-accent-foreground)] hover:underline"
        >
          <CornerDownRightIcon aria-hidden="true" className="size-3 shrink-0" />
          <span className="truncate">{label || t("noteComments.emptyLine", locale)}</span>
        </button>
      )}
      {editing ? (
        <CommentEditor initial={comment.body} saveLabel={t("common.save", locale)} onSave={edit} onCancel={() => setEditing(false)} />
      ) : (
        <>
          {/* One on a line reads in full in its card, beside its pin: here, how it starts. */}
          {label !== null ? <p className="line-clamp-2 text-[13px] leading-[1.45] break-words">{comment.body}</p> : <CommentPreview body={comment.body} />}
          <div className="-my-1 flex min-w-0 items-center gap-1.5">
            <PinAvatar userId={comment.updatedBy} size={16} />
            <p className="min-w-0 flex-1 truncate text-[11.5px] text-muted-foreground">
              {by} · {formatRelativeTime(comment.updatedAt, locale)}
            </p>
            <CommentActions comment={comment} noteId={noteId} act={act} onEdit={() => setEditing(true)} anchored={label !== null} canAttach={props.canAttach} />
          </div>
        </>
      )}
    </li>
  );
}
