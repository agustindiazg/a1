import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Input } from "@ui-sdk/react/input";
import { type createMenuController, MenuTrigger } from "@ui-sdk/react/menu";
import {
  AlignLeftIcon,
  BellIcon,
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileTextIcon,
  GripVerticalIcon,
  MoreHorizontalIcon,
  NotebookTextIcon,
  RepeatIcon,
  RotateCcwIcon,
  Trash2Icon,
} from "lucide-react";
import { ProjectGlyph } from "@/components/ProjectGlyph";
import { TaskAssignButton, TaskQuickActions } from "@/components/TaskQuickActions";
import { Button } from "@/components/ui/button";
import { UserAvatar } from "@/components/ui/user-avatar";
import { formatDueDateTime } from "@/lib/dates";
import { t, tf, useLocale } from "@/lib/i18n";
import { actions, displayName, displayNameOf, getState, profileOf } from "@/lib/store";
import { cn } from "@/lib/utils";
import { formatRecurrenceSummary } from "../../../shared/recurrence.ts";
import type { Project, Task, TaskPriority } from "../../../shared/types.ts";

const URL_RE = /(https?:\/\/[^\s<>"']+)/g;
const SWIPE_WIDTH = 92;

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
  /** Highlighted and currently open in the Task Detail Inspector. */
  selected?: boolean;
  /** Optional accent CSS color for the selected-row edge bar (defaults to --app-tint). */
  accentColor?: string;
  /** Opens this task in the Task Detail Inspector. */
  onSelect?: (opts?: { focus?: "title" | "notes" | "subtasks" }) => void;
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
  projectBadge?: Project;
  draggable?: boolean;
  /** Reserve the left drag-handle column even when this single row cannot be dragged (keeps checkboxes aligned). */
  reserveDragSpace?: boolean;
  dragState?: "dragging" | "drop-before" | "drop-after" | null;
  onDragHandlePointerDown?: (event: PointerEvent<HTMLButtonElement>) => void;
  onMoveByKey?: (direction: -1 | 1) => void;
  /** Runs a ⋯ menu action (`due:today`, `prio:2`, `delete`…). When set, desktop hover shows them as a second row. */
  onAction?: (value: string) => void;
};

export function TaskItem({
  task,
  shared,
  flashing,
  compact,
  selected = false,
  accentColor,
  onSelect,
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
  projectBadge,
  draggable = false,
  reserveDragSpace = false,
  dragState = null,
  onDragHandlePointerDown,
  onMoveByKey,
  onAction,
}: Props) {
  const locale = useLocale();
  const ref = useRef<HTMLLIElement>(null);

  // Genuine iOS swipe-reveal state: positive offset reveals Complete on left, negative reveals Date on right.
  const [swipeAction, setSwipeAction] = useState<"complete" | "date" | null>(null);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const [isSwiping, setIsSwiping] = useState(false);
  const swipe = useRef<{ x: number; y: number; startOffset: number; horizontal: boolean } | null>(null);
  const suppressTap = useRef(false);

  useEffect(() => {
    const close = (event: Event) => {
      if ((event as CustomEvent<number>).detail === task.id) return;
      setSwipeAction(null);
      setSwipeOffset(0);
      setIsSwiping(false);
      swipe.current = null;
    };
    window.addEventListener("a1:task-swipe", close);
    return () => window.removeEventListener("a1:task-swipe", close);
  }, [task.id]);

  const [notesOpen, setNotesOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState(task.notes ?? "");
  const [subtasksExpanded, setSubtasksExpanded] = useState(false);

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
        { height: "0px", opacity: 0 },
      ],
      { duration: 200, easing: "ease-out", fill: "forwards" },
    );
    return () => animation.cancel();
  }, [leaving]);

  function closeSwipe() {
    setSwipeAction(null);
    setSwipeOffset(0);
    setIsSwiping(false);
    swipe.current = null;
  }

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
    if (swipeAction) {
      closeSwipe();
      return;
    }
    // On touch devices, tapping the title checks off the task (no accidental keyboard);
    // details & editing live in the ⋯ menu and note chip. On desktop, clicking opens the Task Detail Inspector.
    if (matchMedia("(pointer: coarse)").matches) {
      actions.checkTask(task.id, !task.done);
    } else if (onSelect) {
      onSelect();
    } else {
      onStartEdit();
    }
  }

  function onRowSurfaceClick(event: MouseEvent<HTMLDivElement>) {
    if (editing || editingNotes || !onSelect) return;
    if (matchMedia("(pointer: coarse)").matches) return;
    const target = event.target as HTMLElement;
    // React bubbles clicks out of portals (e.g. a quick-action menu's items), so only real row clicks count.
    if (!event.currentTarget.contains(target)) return;
    // The right-hand controls column too: its buttons slide on hover, so a click can land in the gaps
    // (or where the assignee circle was a moment ago) and shouldn't open the task.
    if (
      target.closest(
        'button, a, input, textarea, select, [data-slot="checkbox"], [data-slot="task-quick-actions"], [data-slot="task-row-controls"]',
      )
    )
      return;
    onSelect();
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
        if (getState().selectedTaskId !== null) {
          const nextId = Number(next.dataset.taskId);
          if (Number.isFinite(nextId)) actions.selectTask(nextId);
        }
      }
      return;
    }
    if (event.key === "k" || event.key === "ArrowUp") {
      const prev = ref.current?.previousElementSibling as HTMLElement | null;
      if (prev?.matches("li[data-task-id]")) {
        event.preventDefault();
        prev.focus();
        if (getState().selectedTaskId !== null) {
          const prevId = Number(prev.dataset.taskId);
          if (Number.isFinite(prevId)) actions.selectTask(prevId);
        }
      }
      return;
    }

    // Row-level shortcuts when the <li> itself has focus (or checkbox is focused).
    if (target !== ref.current && target.getAttribute("data-slot") !== "checkbox") return;

    if (event.key === "x" || (event.key === " " && target === ref.current)) {
      event.preventDefault();
      actions.checkTask(task.id, !task.done);
    } else if (event.key === "e") {
      event.preventDefault();
      onStartEdit();
    } else if (event.key === "Enter" && target === ref.current) {
      event.preventDefault();
      if (onSelect) onSelect();
      else onStartEdit();
    } else if (event.key === "o") {
      event.preventDefault();
      if (onSelect) onSelect({ focus: "notes" });
      else if (task.notes) setNotesOpen((v) => !v);
      else onStartEditNotes?.();
    } else if ((event.key === "d" || event.key === "r") && onOpenDueDate) {
      event.preventDefault();
      onOpenDueDate();
    } else if (event.key === "s" && onSelect) {
      event.preventDefault();
      onSelect({ focus: "subtasks" });
    } else if (event.key === "1" || event.key === "2" || event.key === "3" || event.key === "0") {
      event.preventDefault();
      void actions.updateTask(task.id, { priority: Number(event.key) as TaskPriority });
    } else if (event.key === "p") {
      event.preventDefault();
      const nextPrio: TaskPriority = task.priority === 0 ? 3 : task.priority === 3 ? 2 : task.priority === 2 ? 1 : 0;
      void actions.updateTask(task.id, { priority: nextPrio });
    } else if (event.key === "Backspace" || event.key === "Delete") {
      event.preventDefault();
      void actions.deleteTask(task.id);
    }
  }

  // Who did it: shown in shared projects, when created via an API/MCP token (e.g. "Added by Claude"),
  // and anywhere it was someone else (e.g. a project passed on from a deleted account).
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
      ? formatDueDateTime(task.dueDate, task.dueTime, locale)
      : task.dueDate
        ? { label: formatDueDateTime(task.dueDate, task.dueTime, locale).label, tone: "normal" as const }
        : null;
  const hasPendingReminder = !task.done && task.reminders.some((r) => r.sentAt === null);
  const subtaskTotal = task.subtasks.length;
  const subtaskDone = subtaskTotal > 0 ? task.subtasks.filter((s) => s.done).length : 0;
  const prioLabel =
    task.priority === 3
      ? t("prio.high", locale)
      : task.priority === 2
        ? t("prio.medium", locale)
        : task.priority === 1
          ? t("prio.low", locale)
          : "";

  // Assigned to an id we no longer know: that account was deleted.
  const assigneeKnown = task.assignedTo !== null ? profileOf(task.assignedTo) : undefined;
  const assigneeGone = task.assignedTo !== null && !assigneeKnown;
  const assignee = shared ? assigneeKnown : undefined;
  const assigneeLabel = assignee
    ? tf("people.assignedTo", { name: displayName(assignee) }, locale)
    : assigneeGone
      ? tf("people.assignedTo", { name: t("common.deletedUser", locale) }, locale)
      : "";

  const currentTranslate = isSwiping
    ? swipeOffset
    : swipeAction === "complete"
      ? SWIPE_WIDTH
      : swipeAction === "date"
        ? -SWIPE_WIDTH
        : 0;

  const showSwipeLayer = isSwiping || swipeAction !== null;
  const hasDragSlot = draggable || reserveDragSpace;
  const hasAssignee = Boolean(assignee || assigneeGone);
  // The note this task is a checkbox line of (read at render: rows re-render with their task).
  const fromNote = task.noteId !== null ? getState().notes.get(task.noteId) : undefined;
  const hasMetaLine = Boolean(meta || due || task.recurrence || hasPendingReminder || subtaskTotal > 0 || projectBadge || task.notes || fromNote);
  const showQuickActions = Boolean(onAction && !editing && !task.done && dragState !== "dragging");
  // Desktop hover controls in the right-hand column (delete, ⋯ and, in shared projects, the assign circle).
  const deskControls = Boolean(onAction && showQuickActions);
  const deskAssign = deskControls && shared;

  return (
    <li
      ref={ref}
      tabIndex={0}
      data-task-id={task.id}
      data-selected={selected ? "true" : undefined}
      onKeyDown={onRowKeyDown}
      onTouchStart={(e) => {
        suppressTap.current = false;
        swipe.current = null;
        if (editing || editingNotes || e.touches.length !== 1) return;
        const target = e.target as HTMLElement;
        if (target.closest('input, textarea, select, a, [data-slot="checkbox"], .touch-none, .task-row-swipe-btn')) return;
        const touch = e.touches[0]!;
        if (touch.clientX < 24 || touch.clientX > window.innerWidth - 24) return;
        window.dispatchEvent(new CustomEvent("a1:task-swipe", { detail: task.id }));
        const base = swipeAction === "complete" ? SWIPE_WIDTH : swipeAction === "date" ? -SWIPE_WIDTH : 0;
        swipe.current = { x: touch.clientX, y: touch.clientY, startOffset: base, horizontal: false };
      }}
      onTouchMove={(e) => {
        const start = swipe.current;
        if (!start) return;
        if (e.touches.length !== 1) {
          swipe.current = null;
          setIsSwiping(false);
          setSwipeOffset(0);
          return;
        }
        const dx = e.touches[0]!.clientX - start.x;
        const dy = e.touches[0]!.clientY - start.y;
        if (!start.horizontal && Math.abs(dy) > 12 && Math.abs(dy) >= Math.abs(dx)) {
          swipe.current = null;
          return;
        }
        if (!start.horizontal && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.5) {
          start.horizontal = true;
          setIsSwiping(true);
        }
        if (start.horizontal) {
          suppressTap.current = true;
          const minOffset = onOpenDueDate ? -(SWIPE_WIDTH + 14) : 0;
          const maxOffset = SWIPE_WIDTH + 14;
          const next = Math.max(minOffset, Math.min(maxOffset, start.startOffset + dx));
          setSwipeOffset(next);
        }
      }}
      onTouchEnd={() => {
        const active = swipe.current;
        swipe.current = null;
        setIsSwiping(false);
        if (!active?.horizontal) return;
        if (swipeOffset >= 44) {
          setSwipeAction("complete");
        } else if (swipeOffset <= -44 && onOpenDueDate) {
          setSwipeAction("date");
        } else {
          setSwipeAction(null);
        }
        setSwipeOffset(0);
      }}
      onTouchCancel={() => {
        closeSwipe();
      }}
      onClickCapture={(e) => {
        if (suppressTap.current) {
          e.preventDefault();
          e.stopPropagation();
          suppressTap.current = false;
        }
      }}
      style={{ touchAction: "pan-y pinch-zoom" }}
      className={cn(
        "task-row-swipe-track group relative flex flex-col outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        dragState === "dragging" && "opacity-60",
        dragState === "drop-before" && "shadow-[inset_0_2px_0_0_var(--app-tint)]",
        dragState === "drop-after" && "shadow-[inset_0_-2px_0_0_var(--app-tint)]",
      )}
    >
      {/* iOS swipe-reveal actions behind the row */}
      {showSwipeLayer && (
        <div className="task-row-swipe-bg" aria-hidden={!swipeAction}>
          <button
            type="button"
            tabIndex={swipeAction === "complete" ? 0 : -1}
            className="task-row-swipe-btn task-row-swipe-complete"
            style={{ opacity: currentTranslate > 8 ? 1 : 0 }}
            onClick={() => {
              closeSwipe();
              actions.checkTask(task.id, !task.done);
            }}
          >
            {task.done ? <RotateCcwIcon aria-hidden="true" /> : <CheckIcon aria-hidden="true" />}
            <span>{task.done ? t("task.reopen", locale) : t("task.complete", locale)}</span>
          </button>

          {onOpenDueDate && (
            <button
              type="button"
              tabIndex={swipeAction === "date" ? 0 : -1}
              className="task-row-swipe-btn task-row-swipe-date ml-auto"
              style={{ opacity: currentTranslate < -8 ? 1 : 0 }}
              onClick={() => {
                closeSwipe();
                onOpenDueDate();
              }}
            >
              <CalendarIcon aria-hidden="true" />
              <span>{t("task.dueDate", locale)}</span>
            </button>
          )}
        </div>
      )}

      {/* Foreground task row */}
      <div
        data-swiping={isSwiping || undefined}
        onClick={onRowSurfaceClick}
        style={
          {
            transform: currentTranslate ? `translate3d(${currentTranslate}px, 0, 0)` : undefined,
            ...(accentColor ? { "--row-accent": accentColor } : {}),
          } as CSSProperties
        }
        className={cn(
          "task-row-foreground flex flex-col px-4 md:rounded-lg md:px-2.5",
          !selected && "md:hover:bg-muted/45",
          selected && "task-row-selected",
          onSelect && !editing && "pointer-fine:cursor-pointer",
          compact ? "py-2.5 md:py-2" : "py-3.5 md:py-2.5",
          hasDragSlot && "pointer-fine:md:pl-1",
          flashing && "bg-[var(--app-accent-soft)] duration-0",
        )}
      >
        <div className="flex items-start gap-3">
          {draggable ? (
            <button
              type="button"
              tabIndex={-1}
              aria-label={`Reorder "${task.title}"`}
              title="Drag to reorder (or Alt+↑/↓)"
              onPointerDown={onDragHandlePointerDown}
              className="qa-sync mt-0.5 hidden size-5 shrink-0 touch-none cursor-grab items-center justify-center rounded text-muted-foreground/50 opacity-0 transition-opacity hover:text-foreground active:cursor-grabbing pointer-fine:flex pointer-fine:group-hover:opacity-100 pointer-fine:group-focus-within:opacity-100"
            >
              <GripVerticalIcon className="size-4" />
            </button>
          ) : reserveDragSpace ? (
            <span aria-hidden="true" className="hidden size-5 shrink-0 pointer-fine:block" />
          ) : null}

          <div
            className="-m-2 mt-[-6px] flex shrink-0 items-center justify-center p-2 md:m-0 md:mt-[2px] md:p-0"
          >
            <Checkbox
              checked={task.done}
              onCheckedChange={(checked) => actions.checkTask(task.id, checked === true)}
              aria-label={prioLabel ? `${task.title} (${t("prio.label", locale)}: ${prioLabel})` : task.title}
              // Priority shows as the flag chip (or "!!!" on phones), not as a tinted checkbox.
              className="size-5 rounded-full md:size-[18px] md:rounded-[5px]"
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
                className="h-8 w-full text-base md:text-sm"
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
                title={onSelect ? t("task.details", locale) : t("task.edit", locale)}
                onClick={onTitleClick}
                onDoubleClick={() => {
                  if (!matchMedia("(pointer: coarse)").matches) onStartEdit();
                }}
                className={cn(
                  "block w-full text-left text-[16px] leading-[1.35] font-[450] break-words md:text-[14.5px] md:leading-[1.45] md:font-normal",
                  onSelect ? "pointer-fine:cursor-pointer" : "pointer-fine:cursor-text",
                  task.done && "text-muted-foreground line-through",
                )}
              >
                {task.title}
                {task.priority > 0 && !task.done && (
                  <span
                    aria-label={`${t("prio.label", locale)}: ${prioLabel}`}
                    title={`${t("prio.label", locale)}: ${prioLabel}`}
                    className={cn(
                      "ml-1.5 inline-block text-[11px] font-bold tracking-tighter align-baseline",
                      task.priority === 3 && "text-[var(--project-red)]",
                      task.priority === 2 && "text-[var(--project-orange)]",
                      task.priority === 1 && "text-[var(--project-blue)]",
                    )}
                  >
                    {"!".repeat(task.priority)}
                  </span>
                )}
              </button>
            )}
            {!editing && (hasMetaLine || showQuickActions) && (
              <div
                className={cn(
                  "mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] leading-snug text-muted-foreground md:mt-0.5 md:text-[12px]",
                  // A line that only holds the hover chips exists on desktop only (they never show on touch).
                  !hasMetaLine && "max-md:hidden pointer-coarse:hidden",
                )}
              >
                {(due || task.recurrence || hasPendingReminder) && (
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={onOpenDueDate}
                    title={task.recurrence ? formatRecurrenceSummary(task.recurrence, locale) : undefined}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-sm hover:underline",
                      // On hover the action chips take over this line: they repeat the date, so this copy steps aside.
                      showQuickActions && "qa-hide-on-hover",
                      due?.tone === "overdue" && "font-medium text-destructive",
                      due?.tone === "today" && "font-medium text-[var(--app-tint)]",
                    )}
                  >
                    <CalendarIcon aria-hidden="true" className="size-3.5 md:size-3" />
                    {due ? due.label : task.recurrence ? formatRecurrenceSummary(task.recurrence, locale) : ""}
                    {hasPendingReminder && <BellIcon aria-label={t("reminder.label", locale)} className="size-3 shrink-0 opacity-85" />}
                    {task.recurrence && <RepeatIcon aria-label={t("repeat.label", locale)} className="size-3 shrink-0 opacity-85" />}
                  </button>
                )}
                {subtaskTotal > 0 && (
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-expanded={subtasksExpanded}
                    onClick={() => setSubtasksExpanded((v) => !v)}
                    className="inline-flex items-center gap-0.5 rounded-full border border-border/80 bg-muted/55 px-1.5 py-0.5 text-[11px] font-medium text-foreground/85 transition-colors hover:bg-muted"
                  >
                    {subtasksExpanded ? (
                      <ChevronDownIcon aria-hidden="true" className="size-3" />
                    ) : (
                      <ChevronRightIcon aria-hidden="true" className="size-3" />
                    )}
                    <span>
                      {subtaskDone}/{subtaskTotal}
                    </span>
                  </button>
                )}
                {projectBadge && (
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => actions.selectProject(projectBadge.id)}
                    // Not an action on the task (moving it is the "Move to…" chip), so it steps aside on hover too.
                    className={cn(
                      "inline-flex min-w-0 items-center gap-1 text-muted-foreground hover:text-foreground",
                      showQuickActions && "qa-hide-on-hover",
                    )}
                  >
                    {(projectBadge.icon || projectBadge.color) && <ProjectGlyph project={projectBadge} size="sm" fallback={null} />}
                    <span className="truncate">{projectBadge.name}</span>
                  </button>
                )}
                {fromNote && (
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => actions.openNote(fromNote.id)}
                    title={t("notes.open", locale)}
                    className={cn("inline-flex min-w-0 items-center gap-1 text-muted-foreground hover:text-foreground", showQuickActions && "qa-hide-on-hover")}
                  >
                    {fromNote.icon ? <span aria-hidden="true">{fromNote.icon}</span> : <NotebookTextIcon aria-hidden="true" className="size-3.5 md:size-3" />}
                    <span className="max-w-[16ch] truncate">{fromNote.title}</span>
                  </button>
                )}
                {task.notes && (
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-expanded={onSelect ? selected : notesOpen}
                    onClick={() => (onSelect ? onSelect({ focus: "notes" }) : setNotesOpen((v) => !v))}
                    className="inline-flex items-center gap-1 rounded-sm hover:text-foreground hover:underline md:hidden"
                  >
                    <FileTextIcon aria-hidden="true" className="size-3.5 md:size-3" />
                    {notesOpen ? t("task.hideNote", locale) : t("task.note", locale)}
                  </button>
                )}
                {meta && <span className={cn(showQuickActions && "qa-hide-on-hover")}>{meta}</span>}
                {onAction && showQuickActions && (
                  <div className="task-quick-actions" data-slot="task-quick-actions">
                    <TaskQuickActions
                      task={task}
                      // Notes open inline under the row instead of the side pane.
                      onAction={(value) => (value === "notes" && onStartEditNotes ? onStartEditNotes() : onAction(value))}
                    />
                  </div>
                )}
              </div>
            )}
          </div>

          <div
            data-slot="task-row-controls"
            className={cn(
              "flex shrink-0 items-center gap-1.5 self-center",
              // Desktop hover controls: reserve the hover width so they never reflow the title; rest items sit right.
              deskControls && "md:pointer-fine:justify-end",
              deskControls && (deskAssign ? "md:pointer-fine:min-w-[96px]" : "md:pointer-fine:min-w-[62px]"),
            )}
          >
            {task.notes && (shared || hasAssignee) && (
              <button
                type="button"
                tabIndex={-1}
                title={t("task.note", locale)}
                aria-label={t("task.note", locale)}
                onClick={() => (onSelect ? onSelect({ focus: "notes" }) : setNotesOpen((v) => !v))}
                className={cn(
                  "hidden size-6 items-center justify-center rounded-md text-muted-foreground/65 transition-colors hover:bg-muted hover:text-foreground md:inline-flex",
                  deskControls && "qa-hide-on-hover",
                )}
              >
                <AlignLeftIcon aria-hidden="true" className="size-3.5" />
              </button>
            )}

            {/* Desktop hover controls: [assignee] [delete] [⋯]. The assignee circle stays put as the "Assign to"
                menu; delete and ⋯ slide in (qa-slot) and push it left, in step with the second-line chips. */}
            {deskAssign && (
              <TaskAssignButton
                task={task}
                onAction={onAction!}
                className={cn("hidden md:pointer-fine:inline-flex", task.assignedTo === null && "qa-slot")}
              />
            )}
            {deskControls && (
              <button
                type="button"
                tabIndex={-1}
                aria-label={t("task.delete", locale)}
                title={t("task.delete", locale)}
                onClick={() => onAction!("delete")}
                className="qa-slot hidden size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground/55 transition-colors hover:bg-destructive/12 hover:text-destructive md:pointer-fine:inline-flex"
              >
                <Trash2Icon className="size-4" />
              </button>
            )}
            <div
              className={cn(
                "relative flex items-center gap-1.5 pointer-fine:size-7 pointer-fine:justify-center",
                // Only ⋯ lives here once the assignee moved out, so the slot collapses at rest.
                deskControls && !(task.notes && !shared && !hasAssignee) && "qa-slot",
              )}
            >
              {assignee && (
                <button
                  type="button"
                  tabIndex={-1}
                  title={assigneeLabel}
                  aria-label={assigneeLabel}
                  onClick={() => onAssigneeClick?.(assignee.id)}
                  className={cn(deskAssign && "md:pointer-fine:hidden", "qa-sync rounded-full transition-opacity outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-fine:group-focus-within:pointer-events-none pointer-fine:group-focus-within:opacity-0 pointer-fine:group-hover:pointer-events-none pointer-fine:group-hover:opacity-0 pointer-fine:group-has-[[data-open]]:pointer-events-none pointer-fine:group-has-[[data-open]]:opacity-0")}
                >
                  <UserAvatar user={assignee} size="xs" className="ring-1 ring-border" />
                </button>
              )}
              {assigneeGone && (
                <span
                  role="img"
                  title={assigneeLabel}
                  aria-label={assigneeLabel}
                  className={cn(deskAssign && "md:pointer-fine:hidden", "qa-sync rounded-full transition-opacity pointer-fine:group-focus-within:opacity-0 pointer-fine:group-hover:opacity-0 pointer-fine:group-has-[[data-open]]:opacity-0")}
                >
                  <UserAvatar user={undefined} size="xs" className="opacity-60 ring-1 ring-border" />
                </span>
              )}
              {task.notes && !shared && !hasAssignee && (
                <button
                  type="button"
                  tabIndex={-1}
                  title={t("task.note", locale)}
                  aria-label={t("task.note", locale)}
                  onClick={() => (onSelect ? onSelect({ focus: "notes" }) : setNotesOpen((v) => !v))}
                  className="qa-sync hidden size-6 items-center justify-center rounded-md text-muted-foreground/65 transition-opacity hover:bg-muted hover:text-foreground md:inline-flex pointer-fine:group-focus-within:pointer-events-none pointer-fine:group-focus-within:opacity-0 pointer-fine:group-hover:pointer-events-none pointer-fine:group-hover:opacity-0 pointer-fine:group-has-[[data-open]]:pointer-events-none pointer-fine:group-has-[[data-open]]:opacity-0"
                >
                  <AlignLeftIcon aria-hidden="true" className="size-3.5" />
                </button>
              )}

              <MenuTrigger
                controller={menu}
                payload={task}
                aria-label={`Options for "${task.title}"`}
                className="qa-sync ios-row-menu-btn inline-flex size-8 items-center justify-center rounded-full text-muted-foreground/55 transition-all hover:bg-muted hover:text-foreground active:bg-muted data-open:opacity-100 pointer-fine:absolute pointer-fine:inset-0 pointer-fine:size-7 pointer-fine:rounded-full pointer-fine:opacity-0 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100"
              >
                <MoreHorizontalIcon className="size-4" />
              </MenuTrigger>
            </div>
          </div>
        </div>

        {subtasksExpanded && subtaskTotal > 0 && (
          <ul
            aria-label={t("subtask.heading", locale)}
            className={cn(
              "mt-2 ml-4 flex flex-col gap-1.5 border-l border-border/80 pl-3.5",
              hasDragSlot && "pointer-fine:md:ml-9",
            )}
          >
            {task.subtasks.map((sub) => (
              <li key={sub.id} className="flex items-center gap-2 text-[13.5px] md:text-[13px]">
                <Checkbox
                  checked={sub.done}
                  onCheckedChange={(checked) => void actions.updateSubtask(task.id, sub.id, { done: checked === true })}
                  aria-label={sub.title}
                  className="size-4 rounded-full md:size-3.5 md:rounded-[4px]"
                >
                  <CheckboxIndicator />
                </Checkbox>
                <span className={cn("min-w-0 flex-1 break-words", sub.done && "text-muted-foreground line-through")}>
                  {sub.title}
                </span>
              </li>
            ))}
          </ul>
        )}

        {(notesOpen || editingNotes) && (
          <div className={cn("mt-2.5 pl-8.5", hasDragSlot && "pointer-fine:md:pl-14")}>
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
                  placeholder={t("task.notePlaceholder", locale)}
                  aria-label={t("task.note", locale)}
                  className="w-full resize-y rounded-lg border bg-background px-3 py-2 text-[14px] leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring md:text-xs"
                />
                <div className="flex items-center justify-end gap-1.5">
                  <Button type="button" size="sm" variant="ghost" className="h-8 px-2.5 text-xs" onClick={cancelNotes}>
                    {t("common.cancel", locale)}
                  </Button>
                  <Button type="button" size="sm" className="h-8 px-3 text-xs" onClick={saveNotes}>
                    {t("task.saveNote", locale)}
                  </Button>
                </div>
              </div>
            ) : task.notes ? (
              <div className="rounded-lg bg-muted/55 px-3 py-2 text-[13px] leading-relaxed text-muted-foreground md:text-xs">
                <p className="whitespace-pre-wrap break-words">{renderLinkedText(task.notes)}</p>
                <div className="mt-1.5 flex justify-end">
                  <button
                    type="button"
                    onClick={() => onStartEditNotes?.()}
                    className="text-[12px] font-medium text-[var(--app-tint)] hover:underline"
                  >
                    {t("task.editNote", locale)}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </li>
  );
}
