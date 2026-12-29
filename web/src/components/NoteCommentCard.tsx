import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { Menu, MenuContent, MenuItem, MenuItemIcon, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { ClipboardCopyIcon, CornerDownRightIcon, EllipsisIcon, LinkIcon, PencilIcon, Trash2Icon, UnlinkIcon } from "lucide-react";
import { pinFor } from "@/components/useCommentPins";
import type { NoteCommentActions } from "@/components/useNoteComments";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { api } from "@/lib/api";
import { formatRelativeTime } from "@/lib/dates";
import { t, tf, useLocale, type Locale } from "@/lib/i18n";
import { copyableComment } from "@/lib/note-comments";
import { actions, displayNameOf, profileOf, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { NOTE_COMMENT_MAX_BYTES, type NoteComment } from "../../../shared/types.ts";

const iconButton =
  "inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground md:size-7";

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
  /** Shows "⌘⏎ saves · Esc cancels" (where there's room for it). */
  showKeys?: boolean;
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

/** A textarea for a comment's Markdown, with Save and Cancel. */
export function CommentEditor({ initial, saveLabel, onSave, onCancel, rows = 6, label, showKeys = false, nudge = 0, onTextChange }: CommentEditorProps) {
  const locale = useLocale();
  const root = useRef<HTMLDivElement>(null);
  useNudge(root, nudge);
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
      {showKeys && (
        <span aria-hidden="true" className="hidden text-[11.5px] text-muted-foreground [@media(hover:hover)]:block">
          {tf("noteComments.keys", { save: SAVE_KEYS }, locale)}
        </span>
      )}
      <div className="flex items-center justify-end gap-1.5">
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
export async function removeComment(noteId: number, id: number, locale: Locale) {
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
export function copyComment(comment: NoteComment, locale: Locale) {
  void navigator.clipboard.writeText(copyableComment(comment.body)).then(() => toast.success(t("notes.copied", locale)));
}

/** Copy, edit, go to or take off its line (or attach it to the cursor's), and delete. */
function CommentMenu({ comment, label, noteId, canAttach, act, onEdit }: Omit<CardProps, "focused"> & { onEdit: () => void }) {
  const locale = useLocale();
  const copy = () => copyComment(comment, locale);
  return (
    <Menu presentation="auto">
      <MenuTrigger
        aria-label={t("noteComments.options", locale)}
        className={cn(iconButton, "md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 md:aria-expanded:opacity-100")}
      >
        <EllipsisIcon aria-hidden="true" className="size-4" />
      </MenuTrigger>
      <MenuContent align="end" collisionPadding={8}>
        <MenuItem value="copy" onSelect={copy}>
          <MenuItemIcon>
            <ClipboardCopyIcon />
          </MenuItemIcon>
          {t("noteComments.copy", locale)}
        </MenuItem>
        <MenuItem value="edit" onSelect={onEdit}>
          <MenuItemIcon>
            <PencilIcon />
          </MenuItemIcon>
          {t("noteComments.edit", locale)}
        </MenuItem>
        {label !== null ? (
          <MenuItem value="detach" onSelect={() => act.detach(comment.id)}>
            <MenuItemIcon>
              <UnlinkIcon />
            </MenuItemIcon>
            {t("noteComments.detach", locale)}
          </MenuItem>
        ) : (
          <MenuItem value="attach" disabled={!canAttach} onSelect={() => act.attach(comment.id)}>
            <MenuItemIcon>
              <LinkIcon />
            </MenuItemIcon>
            {t(canAttach ? "noteComments.attach" : "noteComments.attachHint", locale)}
          </MenuItem>
        )}
        <MenuSeparator />
        <MenuItem value="delete" destructive onSelect={() => void removeComment(noteId, comment.id, locale)}>
          <MenuItemIcon>
            <Trash2Icon />
          </MenuItemIcon>
          {t("noteComments.delete", locale)}
        </MenuItem>
      </MenuContent>
    </Menu>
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
            <CommentMenu {...props} onEdit={() => setEditing(true)} />
          </div>
        </>
      )}
    </li>
  );
}
