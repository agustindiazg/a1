import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Input } from "@ui-sdk/react/input";
import { type createMenuController, MenuTrigger } from "@ui-sdk/react/menu";
import { CalendarIcon, FileTextIcon, GripVerticalIcon, MoreHorizontalIcon, Trash2Icon } from "lucide-react";
import { ListGlyph } from "@/components/ListGlyph";
import { Button, buttonVariants } from "@/components/ui/button";
import { UserAvatar } from "@/components/ui/user-avatar";
import { formatDueDate } from "@/lib/dates";
import { t, tf, useLocale } from "@/lib/i18n";
import { actions, displayName, displayNameOf, getState, profileOf } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { List, Task } from "../../../shared/types.ts";

const URL_RE = /(https?:\/\/[^\s<>"']+)/g;

/** Render plain text with clickable https:// links (no innerHTML / XSS). */
function renderLinkedText(text: string): ReactNode[] {
  return text.split(URL_RE).map((part, i) =>
    /^https?:\/\//.test(part) ? (
      <a
        key={i}
        href={part}
        target="_blank"
        rel="noopener noreferrer"
        className="text-foreground underline underline-offset-2 hover:text-primary"
      >
        {part}
      </a>
    ) : (
      part
    ),
  );
}

type Props = {
  task: Task;
  shared: boolean;
  flashing: boolean;
  compact: boolean;
  /** Fading out and collapsing, on its way to the Completed section or out of view. */
  leaving?: boolean;
  menu: ReturnType<typeof createMenuController<Task>>;
  editing: boolean;
  onStartEdit: () => void;
  onStopEdit: () => void;
  editingNotes?: boolean;
  onStartEditNotes?: () => void;
  onStopEditNotes?: () => void;
  onOpenDueDate?: () => void;
  onAssigneeClick?: (userId: number) => void;
  listBadge?: List;
  draggable?: boolean;
  dragState?: "dragging" | "drop-before" | "drop-after" | null;
  onDragHandlePointerDown?: (event: PointerEvent<HTMLButtonElement>) => void;
  onMoveByKey?: (direction: -1 | 1) => void;
};

export function TaskItem({
  task,
  shared,
  flashing,
  compact,
  leaving = false,
  menu,
  editing,
  onStartEdit,
  onStopEdit,
  editingNotes = false,
  onStartEditNotes,
  onStopEditNotes,
  onOpenDueDate,
  onAssigneeClick,
  listBadge,
  draggable = false,
  dragState = null,
  onDragHandlePointerDown,
  onMoveByKey,
}: Props) {
  const locale = useLocale();
  const ref = useRef<HTMLLIElement>(null);
  const [swipeAction, setSwipeAction] = useState<"complete" | "date" | null>(null);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const swipe = useRef<{ x: number; y: number; horizontal: boolean } | null>(null);
  const suppressTap = useRef(false);
  useEffect(() => {
    const close = () => { setSwipeAction(null); setSwipeOffset(0); swipe.current = null; };
    window.addEventListener("a1:task-swipe", close);
    return () => window.removeEventListener("a1:task-swipe", close);
  }, []);
  const [notesOpen, setNotesOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState(task.notes ?? "");

  useEffect(() => {
    if (editingNotes) {
      setNotesOpen(true);
      setNoteDraft(task.notes ?? "");
    }
  }, [editingNotes, task.notes]);

  useEffect(() => {
    const el = ref.current;
    if (!leaving || !el) return;
    const animation = el.animate(
      [
        { height: `${el.offsetHeight}px`, opacity: 1 },
        { height: "0px", opacity: 0, paddingBlock: "0px" },
      ],
      { duration: 200, easing: "ease-out", fill: "forwards" },
    );
    return () => animation.cancel();
  }, [leaving]);

  function focusRow() {
    requestAnimationFrame(() => ref.current?.focus());
  }

  function save(value: string) {
    onStopEdit();
    const title = value.trim();
    if (title && title !== task.title) void actions.updateTask(task.id, { title });
    focusRow();
  }

  function cancelEdit() {
    onStopEdit();
    focusRow();
  }

  function saveNotes() {
    const cleaned = noteDraft.trim() || null;
    onStopEditNotes?.();
    if (cleaned !== (task.notes ?? null)) {
      void actions.updateTask(task.id, { notes: cleaned });
    }
    if (!cleaned) setNotesOpen(false);
    focusRow();
  }

  function cancelNotes() {
    onStopEditNotes?.();
    if (!task.notes) setNotesOpen(false);
    focusRow();
  }

  function onTitleClick() {
    // On touch devices, tapping the title checks off the task (no accidental keyboard);
    // editing lives in the ⋯ menu. On desktop, clicking the title edits inline.
    if (matchMedia("(pointer: coarse)").matches) {
      actions.checkTask(task.id, !task.done);
    } else {
      onStartEdit();
    }
  }

  function onRowKeyDown(event: KeyboardEvent<HTMLLIElement>) {
    const target = event.target as HTMLElement;
    const inField = target.tagName === "INPUT" || target.tagName === "TEXTAREA";
    if (inField || editing || editingNotes) return;

    if (event.altKey && onMoveByKey) {
      if (event.key === "ArrowUp") {
        event.preventDefault();
        onMoveByKey(-1);
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        onMoveByKey(1);
        return;
      }
    }

    if (event.metaKey || event.ctrlKey || event.altKey) return;

    if (event.key === "j" || event.key === "ArrowDown") {
      const next = ref.current?.nextElementSibling as HTMLElement | null;
      if (next?.matches("li[data-task-id]")) {
        event.preventDefault();
        next.focus();
      }
      return;
    }
    if (event.key === "k" || event.key === "ArrowUp") {
      const prev = ref.current?.previousElementSibling as HTMLElement | null;
      if (prev?.matches("li[data-task-id]")) {
        event.preventDefault();
        prev.focus();
      }
      return;
    }

    // Row-level shortcuts when the <li> itself has focus (or checkbox is focused).
    if (target !== ref.current && target.getAttribute("data-slot") !== "checkbox") return;

    if (event.key === "x" || (event.key === " " && target === ref.current)) {
      event.preventDefault();
      actions.checkTask(task.id, !task.done);
    } else if (event.key === "e" || (event.key === "Enter" && target === ref.current)) {
      event.preventDefault();
      onStartEdit();
    } else if (event.key === "o") {
      event.preventDefault();
      if (task.notes) setNotesOpen((v) => !v);
      else onStartEditNotes?.();
    } else if (event.key === "d" && onOpenDueDate) {
      event.preventDefault();
      onOpenDueDate();
    } else if (event.key === "Backspace" || event.key === "Delete") {
      event.preventDefault();
      void actions.deleteTask(task.id);
    }
  }

  // Who did it: shown in shared lists, when created via an API/MCP token (e.g. "Added by Claude"),
  // and anywhere it was someone else (e.g. a list passed on from a deleted account).
  const me = getState().user?.id;
  const actor = task.done ? task.completedBy : task.createdBy;
  let meta: ReactNode = null;
  if (task.done) {
    if (shared || actor !== me) {
      meta = tf("people.doneBy", { name: displayNameOf(task.completedBy) }, locale);
    }
  } else if (task.createdVia) {
    meta =
      !shared || task.createdBy === me ? (
        <>
          {t("people.addedViaPrefix", locale)} <em className="italic">{task.createdVia}</em>
        </>
      ) : (
        <>
          {tf("people.addedBy", { name: displayNameOf(task.createdBy) }, locale)} {t("people.viaPrefix", locale)}{" "}
          <em className="italic">{task.createdVia}</em>
        </>
      );
  } else if ((shared || actor !== me) && !compact) {
    meta = tf("people.addedBy", { name: displayNameOf(task.createdBy) }, locale);
  }

  const due =
    task.dueDate && !task.done
      ? formatDueDate(task.dueDate)
      : task.dueDate
        ? { label: formatDueDate(task.dueDate).label, tone: "normal" as const }
        : null;

  // Assigned to an id we no longer know: that account was deleted.
  const assigneeKnown = task.assignedTo !== null ? profileOf(task.assignedTo) : undefined;
  const assigneeGone = task.assignedTo !== null && !assigneeKnown;
  const assignee = shared ? assigneeKnown : undefined;
  const assigneeLabel = assignee
    ? tf("people.assignedTo", { name: displayName(assignee) })
    : assigneeGone
      ? tf("people.assignedTo", { name: t("common.deletedUser") })
      : "";

  return (
    <li
      ref={ref}
      tabIndex={0}
      data-task-id={task.id}
      onKeyDown={onRowKeyDown}
      onTouchStart={e => {
        suppressTap.current = false;
        swipe.current = null;
        if (editing || editingNotes || e.touches.length !== 1) return;
        const target = e.target as HTMLElement;
        if (target.closest('input, textarea, select, a, [data-slot="checkbox"], .touch-none, .swipe-actions')) return;
        const touch = e.touches[0]!;
        if (touch.clientX < 24 || touch.clientX > window.innerWidth - 24) return;
        window.dispatchEvent(new Event("a1:task-swipe"));
        suppressTap.current = false;
        swipe.current = { x: touch.clientX, y: touch.clientY, horizontal: false };
      }}
      onTouchMove={e => {
        const start = swipe.current;
        if (!start) return;
        if (e.touches.length !== 1) { swipe.current = null; setSwipeOffset(0); return; }
        const dx = e.touches[0]!.clientX - start.x;
        const dy = e.touches[0]!.clientY - start.y;
        if (!start.horizontal && Math.abs(dy) > 12 && Math.abs(dy) >= Math.abs(dx)) { swipe.current = null; return; }
        if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.5) start.horizontal = true;
        if (start.horizontal) { suppressTap.current = true; setSwipeOffset(Math.max(-64, Math.min(64, dx))); }
      }}
      onTouchEnd={() => {
        if (swipe.current?.horizontal && Math.abs(swipeOffset) >= 40) setSwipeAction(swipeOffset > 0 ? "complete" : onOpenDueDate ? "date" : null);
        swipe.current = null;
        setSwipeOffset(0);
      }}
      onTouchCancel={() => { swipe.current = null; setSwipeOffset(0); setSwipeAction(null); }}
      onClickCapture={e => { if (suppressTap.current) { e.preventDefault(); e.stopPropagation(); suppressTap.current = false; } }}
      style={{ touchAction: "pan-y pinch-zoom" }}
      className={cn(
        "group relative flex flex-col overflow-hidden px-4 transition-colors duration-500 outline-none focus-visible:bg-muted/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        compact ? "py-2 pointer-coarse:min-h-11" : "py-3",
        draggable && "pl-2",
        flashing && "bg-muted duration-0",
        dragState === "dragging" && "bg-muted/70 opacity-60",
        dragState === "drop-before" && "shadow-[inset_0_2px_0_0_var(--color-primary)]",
        dragState === "drop-after" && "shadow-[inset_0_-2px_0_0_var(--color-primary)]",
      )}
    >
      <div className="flex items-center gap-3" style={{ transform: swipeOffset ? `translateX(${swipeOffset}px)` : undefined }}>
        {draggable && (
          <button
            type="button"
            tabIndex={-1}
            aria-label={`Reorder "${task.title}"`}
            title="Drag to reorder (or Alt+↑/↓)"
            onPointerDown={onDragHandlePointerDown}
            className="flex size-6 shrink-0 touch-none cursor-grab items-center justify-center rounded text-muted-foreground/60 opacity-60 transition-opacity hover:text-foreground active:cursor-grabbing pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:group-focus-within:opacity-100"
          >
            <GripVerticalIcon className="size-4" />
          </button>
        )}

        <div className="-m-2.5 flex items-center justify-center p-2.5 pointer-fine:m-0 pointer-fine:p-0">
          <Checkbox
            checked={task.done}
            onCheckedChange={(checked) => actions.checkTask(task.id, checked === true)}
            aria-label={task.title}
            className="size-5 rounded-[0.3rem]"
          >
            <CheckboxIndicator />
          </Checkbox>
        </div>

        <div className="min-w-0 flex-1">
          {editing ? (
            <Input
              autoFocus
              defaultValue={task.title}
              aria-label="Task title"
              maxLength={500}
              className="h-8 w-full text-base sm:text-sm"
              onBlur={(e) => save(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") save(e.currentTarget.value);
                if (e.key === "Escape") cancelEdit();
              }}
            />
          ) : (
            <button
              type="button"
              tabIndex={-1}
              title="Edit"
              onClick={onTitleClick}
              className={cn(
                "block w-full text-left text-sm break-words pointer-fine:cursor-text",
                task.done && "text-muted-foreground line-through",
              )}
            >
              {task.title}
            </button>
          )}
          {!editing && (meta || due || listBadge || task.notes) && (
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground">
              {due && (
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={onOpenDueDate}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-sm hover:underline",
                    due.tone === "overdue" && "font-medium text-destructive",
                    due.tone === "today" && "font-medium text-foreground",
                  )}
                >
                  <CalendarIcon aria-hidden="true" className="size-3" />
                  {due.label}
                </button>
              )}
              {task.notes && (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-expanded={notesOpen}
                  onClick={() => setNotesOpen((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-sm hover:text-foreground hover:underline"
                >
                  <FileTextIcon aria-hidden="true" className="size-3" />
                  {notesOpen ? "Hide note" : "Note"}
                </button>
              )}
              {listBadge && (
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => actions.selectList(listBadge.id)}
                  className="inline-flex min-w-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[0.6875rem] font-medium text-muted-foreground hover:text-foreground"
                >
                  {(listBadge.icon || listBadge.color) && <ListGlyph list={listBadge} size="sm" fallback={null} />}
                  <span className="truncate">{listBadge.name}</span>
                </button>
              )}
              {meta && <span>{meta}</span>}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {assignee && (
            <button
              type="button"
              tabIndex={-1}
              title={assigneeLabel}
              aria-label={assigneeLabel}
              onClick={() => onAssigneeClick?.(assignee.id)}
              className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <UserAvatar user={assignee} size="xs" className="ring-1 ring-border" />
            </button>
          )}
          {assigneeGone && (
            <span role="img" title={assigneeLabel} aria-label={assigneeLabel} className="rounded-full">
              <UserAvatar user={undefined} size="xs" className="opacity-60 ring-1 ring-border" />
            </span>
          )}
          <MenuTrigger
            controller={menu}
            payload={task}
            aria-label={`Options for "${task.title}"`}
            className={buttonVariants({
              variant: "ghost",
              size: "icon-sm",
              className:
                "text-muted-foreground opacity-80 data-open:opacity-100 pointer-fine:opacity-0 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100",
            })}
          >
            <MoreHorizontalIcon />
          </MenuTrigger>
          <Button
            variant="ghost"
            size="icon-sm"
            tabIndex={-1}
            aria-label={`Delete "${task.title}"`}
            onClick={() => void actions.deleteTask(task.id)}
            className="hidden text-muted-foreground opacity-0 hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100 pointer-fine:inline-flex"
          >
            <Trash2Icon />
          </Button>
        </div>
      </div>

      {swipeAction && <div className="swipe-actions flex items-center justify-end gap-2 pt-3">
        <Button variant="outline" onClick={() => setSwipeAction(null)}>{locale === "es" ? "Cancelar" : "Cancel"}</Button>
        <Button onClick={() => {
          setSwipeAction(null);
          if (swipeAction === "date") onOpenDueDate?.();
          else actions.checkTask(task.id, !task.done);
        }}>{swipeAction === "date" ? (locale === "es" ? "Cambiar fecha" : "Change date") : task.done ? (locale === "es" ? "Reabrir" : "Reopen") : (locale === "es" ? "Completar" : "Complete")}</Button>
      </div>}
      {(notesOpen || editingNotes) && (
        <div className={cn("mt-2", draggable ? "pl-14" : "pl-8")}>
          {editingNotes ? (
            <div className="flex flex-col gap-2">
              <textarea
                autoFocus
                rows={3}
                maxLength={4000}
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    cancelNotes();
                  } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    saveNotes();
                  }
                }}
                placeholder="Add notes, details, or links…"
                aria-label="Task notes"
                className="w-full resize-y rounded-md border bg-background px-2.5 py-2 text-xs leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <div className="flex items-center justify-end gap-1.5">
                <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={cancelNotes}>
                  Cancel
                </Button>
                <Button type="button" size="sm" className="h-7 px-2.5 text-xs" onClick={saveNotes}>
                  Save note
                </Button>
              </div>
            </div>
          ) : task.notes ? (
            <div className="rounded-md border bg-muted/30 px-2.5 py-2 text-xs leading-relaxed text-muted-foreground">
              <p className="whitespace-pre-wrap break-words">{renderLinkedText(task.notes)}</p>
              <div className="mt-1.5 flex justify-end">
                <button
                  type="button"
                  onClick={() => onStartEditNotes?.()}
                  className="text-[0.6875rem] font-medium text-foreground underline-offset-2 hover:underline"
                >
                  Edit note
                </button>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </li>
  );
}
