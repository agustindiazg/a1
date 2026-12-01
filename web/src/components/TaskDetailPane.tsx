import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type FormEvent as ReactFormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Drawer, DrawerBackdrop, DrawerContent, DrawerHandle, DrawerTitle } from "@ui-sdk/react/drawer";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuItemIcon,
  MenuSeparator,
  MenuTrigger,
} from "@ui-sdk/react/menu";
import {
  ArrowUpRightIcon,
  BellIcon,
  CalendarIcon,
  CheckIcon,
  ExternalLinkIcon,
  FlagIcon,
  MoreHorizontalIcon,
  PlusIcon,
  RepeatIcon,
  Trash2Icon,
  NotebookTextIcon,
  UserRoundIcon,
  XIcon,
} from "lucide-react";
import { AssigneeMenuItem } from "@/components/AssigneeMenuItem";
import { DueDateDialog } from "@/components/DueDateDialog";
import { ProjectGlyph } from "@/components/ProjectGlyph";
import { Button, buttonVariants } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { UserAvatar } from "@/components/ui/user-avatar";
import { addDaysIso, formatDueDateTime, todayIso } from "@/lib/dates";
import { t, tf, useLocale } from "@/lib/i18n";
import { useCanSplitDetail, useIsMobile } from "@/lib/media";
import { useSidebarCollapsed } from "@/lib/sidebar";
import { storageGet, storageSet } from "@/lib/storage";
import { actions, displayName, displayNameOf, prefsOf, profileOf, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { formatRecurrenceSummary } from "../../../shared/recurrence.ts";
import type { Project, Task, TaskPriority } from "../../../shared/types.ts";

const URL_EXTRACT_RE = /https?:\/\/[^\s<>"')]+/g;
const DETAIL_WIDTH_KEY = "detailPaneWidth";
const MIN_DETAIL_WIDTH = 320;
const MAX_DETAIL_WIDTH = 560;

function extractLinks(text: string): string[] {
  const found = text.match(URL_EXTRACT_RE);
  if (!found) return [];
  return [...new Set(found)].slice(0, 6);
}

function formatLinkLabel(raw: string): string {
  try {
    const u = new URL(raw);
    const path = u.pathname === "/" ? "" : u.pathname;
    const combined = `${u.hostname.replace(/^www\./, "")}${path}`;
    return combined.length > 42 ? `${combined.slice(0, 41)}…` : combined;
  } catch {
    return raw.length > 42 ? `${raw.slice(0, 41)}…` : raw;
  }
}

function readSavedDetailWidth(): number | null {
  const raw = Number(storageGet(DETAIL_WIDTH_KEY));
  if (!Number.isFinite(raw) || raw < MIN_DETAIL_WIDTH || raw > MAX_DETAIL_WIDTH) return null;
  return raw;
}

function autoResizeTextarea(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = "0px";
  el.style.height = `${el.scrollHeight}px`;
}

/**
 * Superlist-style expandable Task Detail Inspector:
 * - Wide desktop (or desktop with collapsed sidebar): docks cleanly side-by-side in a framed pane.
 * - Tighter desktop viewport: slides over the right edge as a crisp overlay pane.
 * - Mobile (< 768px): presents as a native bottom drawer sheet.
 */
export function TaskDetailPane() {
  const { selectedTaskId, tasks, projects } = useStore();
  const isMobile = useIsMobile();
  const sidebarCollapsed = useSidebarCollapsed();
  const canSplit = useCanSplitDetail(sidebarCollapsed);
  const locale = useLocale();

  const [savedWidth, setSavedWidth] = useState<number | null>(() => readSavedDetailWidth());
  const [resizing, setResizing] = useState(false);

  const task = selectedTaskId !== null ? (tasks.get(selectedTaskId) ?? null) : null;
  const project = task ? (projects.get(task.projectId) ?? null) : null;

  // Keep the last task around briefly while the mobile drawer animates closed.
  const [drawerTask, setDrawerTask] = useState<Task | null>(task);
  if (task && task !== drawerTask) setDrawerTask(task);
  const drawerProject = drawerTask ? (projects.get(drawerTask.projectId) ?? null) : null;

  // Escape closes the detail inspector on desktop (unless a dialog/menu is open).
  useEffect(() => {
    if (!task || isMobile) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      event.preventDefault();
      const closedId = task!.id;
      actions.selectTask(null);
      requestAnimationFrame(() => {
        document.querySelector<HTMLElement>(`li[data-task-id="${closedId}"]`)?.focus();
      });
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [task, isMobile]);

  function startResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    const pane = event.currentTarget.parentElement;
    if (!pane) return;
    const startX = event.clientX;
    const startWidth = pane.getBoundingClientRect().width;
    setResizing(true);

    const onMove = (e: PointerEvent) => {
      const next = Math.round(Math.max(MIN_DETAIL_WIDTH, Math.min(MAX_DETAIL_WIDTH, startWidth + (startX - e.clientX))));
      setSavedWidth(next);
    };

    const onEnd = (e: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      setResizing(false);
      const finalWidth = Math.round(Math.max(MIN_DETAIL_WIDTH, Math.min(MAX_DETAIL_WIDTH, startWidth + (startX - e.clientX))));
      setSavedWidth(finalWidth);
      storageSet(DETAIL_WIDTH_KEY, String(finalWidth));
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  }

  function resetWidth() {
    setSavedWidth(null);
    storageSet(DETAIL_WIDTH_KEY, "");
  }

  if (isMobile) {
    return (
      <Drawer
        side="bottom"
        open={task !== null}
        onOpenChange={(next) => {
          if (!next) actions.selectTask(null);
        }}
        onOpenChangeComplete={(open) => {
          if (!open) setDrawerTask(null);
        }}
      >
        <DrawerBackdrop className="bg-black/35" />
        <DrawerContent className="ios-sheet h-[84dvh] max-h-[calc(var(--visual-viewport-height,100dvh)-env(safe-area-inset-top)-12px)] overflow-hidden">
          <DrawerTitle className="sr-only">{drawerTask?.title ?? t("task.details", locale)}</DrawerTitle>
          <div className="flex flex-col items-center bg-[var(--app-detail-header)] pt-2.5 pb-1">
            <DrawerHandle aria-label={t("task.closeDetails", locale)} />
          </div>
          {drawerTask && drawerProject && (
            <TaskDetailContent key={drawerTask.id} task={drawerTask} project={drawerProject} onClose={() => actions.selectTask(null)} />
          )}
        </DrawerContent>
      </Drawer>
    );
  }

  if (!task || !project) return null;

  if (canSplit) {
    return (
      <aside
        aria-label={t("task.details", locale)}
        data-task-detail="split"
        style={{ width: savedWidth ? `${savedWidth}px` : "clamp(340px, 38%, 480px)" }}
        className={cn(
          "task-detail-pane relative flex h-full shrink-0 flex-col overflow-hidden rounded-2xl border border-[var(--app-pane-border)] bg-[var(--app-surface)] shadow-[0_1px_3px_rgba(0,0,0,0.03)]",
          resizing && "select-none",
        )}
      >
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t("task.resizeDetails", locale)}
          title={t("task.resizeDetails", locale)}
          onPointerDown={startResize}
          onDoubleClick={resetWidth}
          className="group absolute inset-y-0 left-0 z-20 w-2 cursor-col-resize"
        >
          <span
            aria-hidden="true"
            className={cn(
              "absolute inset-y-6 left-0.5 w-0.5 rounded-full transition-colors group-hover:bg-[var(--app-tint)]/55",
              resizing && "bg-[var(--app-tint)]",
            )}
          />
        </div>
        <TaskDetailContent key={task.id} task={task} project={project} onClose={() => actions.selectTask(null)} />
      </aside>
    );
  }

  // Tighter desktop viewport (md with sidebar open): float smoothly over the right side of the workspace.
  return (
    <>
      <div
        aria-hidden="true"
        onClick={() => actions.selectTask(null)}
        className="fixed inset-0 z-30 bg-black/15 transition-opacity"
      />
      <aside
        aria-label={t("task.details", locale)}
        data-task-detail="overlay"
        className="task-detail-pane fixed top-2.5 right-2.5 bottom-2.5 z-40 flex w-[min(420px,calc(100vw-28px))] flex-col overflow-hidden rounded-2xl border border-[var(--app-pane-border)] bg-[var(--app-surface)] shadow-2xl"
      >
        <TaskDetailContent key={task.id} task={task} project={project} onClose={() => actions.selectTask(null)} />
      </aside>
    </>
  );
}

function TaskDetailContent({ task, project, onClose }: { task: Task; project: Project; onClose: () => void }) {
  const { projects, user, detailFocus, notes } = useStore();
  const locale = useLocale();
  const shared = project.members.length > 1;

  const [titleDraft, setTitleDraft] = useState(task.title);
  const [notesDraft, setNotesDraft] = useState(task.notes ?? "");
  const [subtaskDraft, setSubtaskDraft] = useState("");
  const [dueDateOpen, setDueDateOpen] = useState(false);

  const titleRef = useRef<HTMLTextAreaElement>(null);
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const subtaskInputRef = useRef<HTMLInputElement>(null);
  const titleFocusedRef = useRef(false);
  const notesFocusedRef = useRef(false);
  const titleDirtyRef = useRef(false);
  const notesDirtyRef = useRef(false);
  const titleDraftRef = useRef(titleDraft);
  const notesDraftRef = useRef(notesDraft);
  const taskRef = useRef(task);
  titleDraftRef.current = titleDraft;
  notesDraftRef.current = notesDraft;
  taskRef.current = task;

  const titleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notesTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Sync live remote/external edits into drafts when the corresponding field is not being edited.
  useEffect(() => {
    if (!titleFocusedRef.current && !titleDirtyRef.current && task.title !== titleDraft) {
      setTitleDraft(task.title);
    }
  }, [task.title, titleDraft]);

  useEffect(() => {
    const incoming = task.notes ?? "";
    if (!notesFocusedRef.current && !notesDirtyRef.current && incoming !== notesDraft) {
      setNotesDraft(incoming);
    }
  }, [task.notes, notesDraft]);

  useLayoutEffect(() => {
    autoResizeTextarea(titleRef.current);
  }, [titleDraft]);

  useLayoutEffect(() => {
    autoResizeTextarea(notesRef.current);
  }, [notesDraft]);

  // Honor one-shot focus requests (e.g. pressing `o` focuses notes, `s` focuses subtasks).
  useEffect(() => {
    if (!detailFocus || detailFocus.taskId !== task.id) return;
    if (detailFocus.field === "subtasks") {
      requestAnimationFrame(() => subtaskInputRef.current?.focus());
      actions.clearDetailFocus();
      return;
    }
    const target = detailFocus.field === "notes" ? notesRef.current : titleRef.current;
    if (target) {
      requestAnimationFrame(() => {
        target.focus();
        const len = target.value.length;
        target.setSelectionRange(len, len);
      });
    }
    actions.clearDetailFocus();
  }, [detailFocus, task.id]);

  function flushTitle() {
    if (titleTimerRef.current) {
      clearTimeout(titleTimerRef.current);
      titleTimerRef.current = null;
    }
    if (!titleDirtyRef.current) return;
    titleDirtyRef.current = false;
    const cleaned = titleDraftRef.current.trim();
    if (!cleaned) {
      setTitleDraft(taskRef.current.title);
      return;
    }
    if (cleaned !== taskRef.current.title) {
      void actions.updateTask(taskRef.current.id, { title: cleaned });
    }
  }

  function flushNotes() {
    if (notesTimerRef.current) {
      clearTimeout(notesTimerRef.current);
      notesTimerRef.current = null;
    }
    if (!notesDirtyRef.current) return;
    notesDirtyRef.current = false;
    const cleaned = notesDraftRef.current.trim() || null;
    if (cleaned !== (taskRef.current.notes ?? null)) {
      void actions.updateTask(taskRef.current.id, { notes: cleaned });
    }
  }

  // Flush any pending unsaved edits cleanly before unmounting or switching tasks.
  useEffect(() => {
    return () => {
      flushTitle();
      flushNotes();
    };
  }, []);

  function onTitleChange(next: string) {
    const singleLine = next.replace(/\r?\n/g, " ");
    setTitleDraft(singleLine);
    titleDirtyRef.current = true;
    if (titleTimerRef.current) clearTimeout(titleTimerRef.current);
    titleTimerRef.current = setTimeout(flushTitle, 550);
  }

  function onTitleKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      flushTitle();
      notesRef.current?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (titleTimerRef.current) clearTimeout(titleTimerRef.current);
      titleDirtyRef.current = false;
      setTitleDraft(task.title);
      titleRef.current?.blur();
    }
  }

  function onNotesChange(next: string) {
    setNotesDraft(next);
    notesDirtyRef.current = true;
    if (notesTimerRef.current) clearTimeout(notesTimerRef.current);
    notesTimerRef.current = setTimeout(flushNotes, 550);
  }

  function onNotesKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      flushNotes();
      notesRef.current?.blur();
    }
  }

  const allProjects = useMemo(() => {
    return [...projects.values()].filter((l) => !prefsOf(l.id).archived || l.id === project.id);
  }, [projects, project.id]);

  const due =
    task.dueDate && !task.done
      ? formatDueDateTime(task.dueDate, task.dueTime, locale)
      : task.dueDate
        ? { label: formatDueDateTime(task.dueDate, task.dueTime, locale).label, tone: "normal" as const }
        : null;
  const hasPendingReminder = !task.done && task.reminders.some((r) => r.sentAt === null);
  const subtaskTotal = task.subtasks.length;
  const subtaskDone = subtaskTotal > 0 ? task.subtasks.filter((s) => s.done).length : 0;
  const subtaskPct = subtaskTotal > 0 ? Math.round((subtaskDone / subtaskTotal) * 100) : 0;
  const prioText =
    task.priority === 3
      ? `!!! ${t("prio.high", locale)}`
      : task.priority === 2
        ? `!! ${t("prio.medium", locale)}`
        : task.priority === 1
          ? `! ${t("prio.low", locale)}`
          : t("prio.label", locale);

  async function submitSubtask(e: ReactFormEvent<HTMLFormElement>) {
    e.preventDefault();
    const cleaned = subtaskDraft.trim();
    if (!cleaned) return;
    setSubtaskDraft("");
    const ok = await actions.addSubtask(task.id, cleaned);
    if (!ok) setSubtaskDraft(cleaned);
    subtaskInputRef.current?.focus();
  }

  async function onSubtaskPaste(e: ReactClipboardEvent<HTMLInputElement>) {
    const raw = e.clipboardData.getData("text");
    if (!raw.includes("\n")) return;
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*(?:[-*•]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, "").trim())
      .filter(Boolean)
      .slice(0, 50);
    if (lines.length < 2) return;
    e.preventDefault();
    await actions.addSubtasksBulk(task.id, lines);
  }

  const assigneeKnown = task.assignedTo !== null ? profileOf(task.assignedTo) : undefined;
  const assigneeGone = task.assignedTo !== null && !assigneeKnown;
  const assignee = shared ? assigneeKnown : undefined;

  const links = useMemo(() => extractLinks(notesDraft), [notesDraft]);

  const accessSummary = useMemo(() => {
    if (!shared) return t("task.onlyYouAccess", locale);
    const peers = project.members.filter((m) => m.id !== user?.id);
    if (peers.length === 1) return tf("task.sharedAccessOne", { names: displayName(peers[0]!) }, locale);
    if (peers.length === 2) {
      const sep = locale === "es" ? " y " : " & ";
      return tf("task.sharedAccess", { names: `${displayName(peers[0]!)}${sep}${displayName(peers[1]!)}` }, locale);
    }
    return tf("task.sharedAccessCount", { n: project.members.length }, locale);
  }, [shared, project.members, user?.id, locale]);

  const createdDate = useMemo(() => {
    const dt = new Date(task.createdAt);
    const sameYear = dt.getFullYear() === new Date().getFullYear();
    return dt.toLocaleDateString(
      locale === "es" ? "es" : "en",
      sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" },
    );
  }, [task.createdAt, locale]);

  const activityLine = useMemo(() => {
    const deletedLabel = t("common.deletedUser", locale);
    if (task.done) {
      return `${tf("people.doneBy", { name: displayNameOf(task.completedBy, deletedLabel) }, locale)} · ${createdDate}`;
    }
    if (task.createdVia) {
      return `${t("people.addedViaPrefix", locale)} ${task.createdVia} · ${createdDate}`;
    }
    if (shared || (task.createdBy !== null && task.createdBy !== user?.id)) {
      return `${tf("people.addedBy", { name: displayNameOf(task.createdBy, deletedLabel) }, locale)} · ${createdDate}`;
    }
    return tf("task.createdOn", { date: createdDate }, locale);
  }, [task.done, task.completedBy, task.createdVia, task.createdBy, shared, user?.id, createdDate, locale]);

  function handleDueAction(value: string) {
    if (value === "today") void actions.updateTask(task.id, { dueDate: todayIso() });
    else if (value === "tomorrow") void actions.updateTask(task.id, { dueDate: addDaysIso(1) });
    else if (value === "next-week") void actions.updateTask(task.id, { dueDate: addDaysIso(7) });
    else if (value === "pick") setDueDateOpen(true);
    else if (value === "clear") void actions.updateTask(task.id, { dueDate: null, dueTime: null, recurrence: null, reminders: [] });
  }

  function handlePriorityAction(value: string) {
    const prio = Number(value) as TaskPriority;
    if ([0, 1, 2, 3].includes(prio)) void actions.updateTask(task.id, { priority: prio });
  }

  function handleProjectMove(targetId: number) {
    if (targetId === task.projectId) return;
    const target = projects.get(targetId);
    if (!target) return;
    void actions.updateTask(task.id, { projectId: targetId }).then((ok) => {
      if (ok) toast.info(`Moved to "${target.name}"`, { description: task.title });
    });
  }

  function handleAssign(value: string) {
    if (value === "assign:clear") {
      void actions.updateTask(task.id, { assignedTo: null });
      return;
    }
    if (value.startsWith("assign:")) {
      void actions.updateTask(task.id, { assignedTo: Number(value.slice(7)) });
    }
  }

  function handleMoreAction(value: string) {
    if (value === "toggle") actions.checkTask(task.id, !task.done);
    else if (value === "share") actions.openDialog("share", project.id);
    else if (value === "delete") {
      onClose();
      void actions.deleteTask(task.id);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Header zone: slightly tinted surface, close button, avatars/menu, large editable title, metadata pills */}
      <div className="shrink-0 border-b border-border/75 bg-[var(--app-detail-header)] px-5 pt-3.5 pb-4 md:px-6 md:pt-4 md:pb-5">
        {/* Top bar */}
        <div className="flex items-center justify-between gap-2 pb-4">
          <button
            type="button"
            onClick={onClose}
            aria-label={t("task.closeDetails", locale)}
            title={`${t("task.closeDetails", locale)} (Esc)`}
            className="inline-flex size-8 items-center justify-center rounded-full bg-foreground/[0.06] text-muted-foreground transition-colors hover:bg-foreground/[0.11] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <XIcon className="size-4" />
          </button>

          <div className="flex items-center gap-2">
            {shared && (
              <button
                type="button"
                onClick={() => actions.openDialog("share", project.id)}
                title={accessSummary}
                aria-label={accessSummary}
                className="flex items-center -space-x-1.5 rounded-full transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                {project.members.slice(0, 3).map((m) => (
                  <UserAvatar key={m.id} user={m} size="xs" className="ring-2 ring-[var(--app-detail-header)]" />
                ))}
                {project.members.length > 3 && (
                  <span className="inline-flex size-5 items-center justify-center rounded-full bg-muted text-[10px] font-semibold text-muted-foreground ring-2 ring-[var(--app-detail-header)]">
                    +{project.members.length - 3}
                  </span>
                )}
              </button>
            )}

            <Menu presentation="auto" onAction={handleMoreAction}>
              <MenuTrigger
                aria-label={`Options for "${task.title}"`}
                className={buttonVariants({
                  variant: "ghost",
                  size: "icon-sm",
                  className: "size-8 rounded-full text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground",
                })}
              >
                <MoreHorizontalIcon className="size-4" />
              </MenuTrigger>
              <MenuContent align="end" collisionPadding={8}>
                <MenuItem value="toggle">
                  <MenuItemIcon>
                    <CheckIcon />
                  </MenuItemIcon>
                  {task.done ? t("task.reopen", locale) : t("task.complete", locale)}
                </MenuItem>
                <MenuItem value="share">
                  <MenuItemIcon>
                    <UserRoundIcon />
                  </MenuItemIcon>
                  {t("project.share", locale)}
                </MenuItem>
                <MenuSeparator />
                <MenuItem value="delete" destructive>
                  <MenuItemIcon>
                    <Trash2Icon />
                  </MenuItemIcon>
                  {t("task.delete", locale)}
                </MenuItem>
              </MenuContent>
            </Menu>
          </div>
        </div>

        {/* Large checkbox + multiline editable title */}
        <div className="flex items-start gap-3">
          <div data-priority={task.priority > 0 ? task.priority : undefined} className="mt-[3px] flex shrink-0 items-center justify-center">
            <Checkbox
              checked={task.done}
              onCheckedChange={(checked) => actions.checkTask(task.id, checked === true)}
              aria-label={task.title}
              className={cn(
                "size-[22px] rounded-full border-muted-foreground/45 md:rounded-[6px]",
                task.priority === 1 && "cb-priority-1",
                task.priority === 2 && "cb-priority-2",
                task.priority === 3 && "cb-priority-3",
              )}
            >
              <CheckboxIndicator />
            </Checkbox>
          </div>

          <textarea
            ref={titleRef}
            rows={1}
            maxLength={500}
            value={titleDraft}
            aria-label="Task title"
            onFocus={() => {
              titleFocusedRef.current = true;
            }}
            onBlur={() => {
              titleFocusedRef.current = false;
              flushTitle();
            }}
            onChange={(e) => onTitleChange(e.currentTarget.value)}
            onKeyDown={onTitleKeyDown}
            className={cn(
              "min-h-[28px] w-full resize-none overflow-hidden bg-transparent text-[20px] leading-[1.28] font-bold tracking-[-0.02em] text-foreground outline-none placeholder:text-muted-foreground/60 md:text-[21px]",
              task.done && "text-muted-foreground line-through",
            )}
          />
        </div>

        {/* Interactive metadata pill row (Superlist style) */}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {/* Project chip */}
          <Menu presentation="auto" onAction={(v) => handleProjectMove(Number(v))}>
            <MenuTrigger
              aria-label={`${t("task.project", locale)}: ${project.name}`}
              className="task-detail-chip task-detail-chip-filled"
            >
              <ProjectGlyph project={project} size="sm" />
              <span className="max-w-[160px] truncate">{project.name}</span>
            </MenuTrigger>
            <MenuContent align="start" collisionPadding={8}>
              {allProjects.map((target) => (
                <MenuItem key={target.id} value={String(target.id)} className="gap-2">
                  <MenuItemIcon>
                    <ProjectGlyph project={target} size="sm" />
                  </MenuItemIcon>
                  <span className="truncate">{target.name}</span>
                  {target.id === project.id && <CheckIcon aria-hidden="true" className="ml-auto size-3.5 text-muted-foreground" />}
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>

          {/* The note this task is a checkbox line of */}
          {task.noteId !== null && notes.get(task.noteId) && (
            <button
              type="button"
              onClick={() => actions.openNote(task.noteId!)}
              aria-label={`${t("notes.open", locale)}: ${notes.get(task.noteId)!.title}`}
              className="task-detail-chip"
            >
              {notes.get(task.noteId)!.icon ? (
                <span aria-hidden="true">{notes.get(task.noteId)!.icon}</span>
              ) : (
                <NotebookTextIcon aria-hidden="true" className="size-3.5" />
              )}
              <span className="max-w-[160px] truncate">{notes.get(task.noteId)!.title}</span>
            </button>
          )}

          {/* Unified Temporal chip (Date + Time + Reminder + Repeat) */}
          <Menu presentation="auto" onAction={handleDueAction}>
            <MenuTrigger
              aria-label={due ? `${t("task.dueDate", locale)}: ${due.label}` : t("task.dueDate", locale)}
              title={task.recurrence ? formatRecurrenceSummary(task.recurrence, locale) : undefined}
              className={cn(
                "task-detail-chip",
                due || task.recurrence ? "task-detail-chip-filled" : "task-detail-chip-empty",
                due?.tone === "overdue" && "text-destructive",
                due?.tone === "today" && "text-[var(--app-tint)]",
              )}
            >
              <CalendarIcon aria-hidden="true" className="size-3.5 shrink-0" />
              <span>{due ? due.label : t("task.dueDate", locale)}</span>
              {hasPendingReminder && <BellIcon aria-hidden="true" className="size-3 shrink-0 opacity-85" />}
              {task.recurrence && <RepeatIcon aria-hidden="true" className="size-3 shrink-0 opacity-85" />}
            </MenuTrigger>
            <MenuContent align="start" collisionPadding={8}>
              <MenuItem value="today">{t("task.dueToday", locale)}</MenuItem>
              <MenuItem value="tomorrow">{t("task.dueTomorrow", locale)}</MenuItem>
              <MenuItem value="next-week">{t("task.dueNextWeek", locale)}</MenuItem>
              <MenuItem value="pick">
                {locale === "es" ? "Hora, aviso y repetir…" : "Time, reminder & repeat…"}
              </MenuItem>
              {(task.dueDate || task.recurrence) && (
                <>
                  <MenuSeparator />
                  <MenuItem value="clear">
                    <MenuItemIcon>
                      <XIcon />
                    </MenuItemIcon>
                    {t("task.dueClear", locale)}
                  </MenuItem>
                </>
              )}
            </MenuContent>
          </Menu>

          {/* Priority chip */}
          <Menu presentation="auto" onAction={handlePriorityAction}>
            <MenuTrigger
              aria-label={`${t("prio.label", locale)}: ${prioText}`}
              className={cn(
                "task-detail-chip",
                task.priority > 0 ? "task-detail-chip-filled" : "task-detail-chip-empty",
                task.priority === 3 && "text-[var(--project-red)]",
                task.priority === 2 && "text-[var(--project-orange)]",
                task.priority === 1 && "text-[var(--project-blue)]",
              )}
            >
              {task.priority === 0 && <FlagIcon aria-hidden="true" className="size-3.5 shrink-0" />}
              <span>{prioText}</span>
            </MenuTrigger>
            <MenuContent align="start" collisionPadding={8}>
              <MenuItem value="3" className="text-[var(--project-red)]">
                !!! {t("prio.high", locale)}
                {task.priority === 3 && <CheckIcon aria-hidden="true" className="ml-auto size-3.5" />}
              </MenuItem>
              <MenuItem value="2" className="text-[var(--project-orange)]">
                !! {t("prio.medium", locale)}
                {task.priority === 2 && <CheckIcon aria-hidden="true" className="ml-auto size-3.5" />}
              </MenuItem>
              <MenuItem value="1" className="text-[var(--project-blue)]">
                ! {t("prio.low", locale)}
                {task.priority === 1 && <CheckIcon aria-hidden="true" className="ml-auto size-3.5" />}
              </MenuItem>
              {task.priority > 0 && (
                <>
                  <MenuSeparator />
                  <MenuItem value="0">
                    <MenuItemIcon>
                      <XIcon />
                    </MenuItemIcon>
                    {t("prio.none", locale)}
                  </MenuItem>
                </>
              )}
            </MenuContent>
          </Menu>

          {/* Assignee chip (for shared projects) */}
          {shared && (
            <Menu presentation="auto" onAction={handleAssign}>
              <MenuTrigger
                aria-label={
                  assignee
                    ? tf("people.assignedTo", { name: displayName(assignee) }, locale)
                    : t("task.assignee", locale)
                }
                className={cn(
                  "task-detail-chip",
                  assignee || assigneeGone ? "task-detail-chip-filled" : "task-detail-chip-empty",
                )}
              >
                {assignee ? (
                  <>
                    <UserAvatar user={assignee} size="xs" className="size-4" />
                    <span className="max-w-[140px] truncate">{displayName(assignee)}</span>
                  </>
                ) : assigneeGone ? (
                  <>
                    <UserAvatar user={undefined} size="xs" className="size-4 opacity-60" />
                    <span>{t("common.deletedUser", locale)}</span>
                  </>
                ) : (
                  <>
                    <UserRoundIcon aria-hidden="true" className="size-3.5 shrink-0" />
                    <span>{t("task.assignee", locale)}</span>
                  </>
                )}
              </MenuTrigger>
              <MenuContent align="start" collisionPadding={8}>
                {project.members.map((m) => (
                  <AssigneeMenuItem key={m.id} member={m} checked={task.assignedTo === m.id} />
                ))}
                {task.assignedTo !== null && (
                  <>
                    <MenuSeparator />
                    <MenuItem value="assign:clear">
                      <MenuItemIcon>
                        <XIcon />
                      </MenuItemIcon>
                      {t("task.unassign", locale)}
                    </MenuItem>
                  </>
                )}
              </MenuContent>
            </Menu>
          )}
        </div>
      </div>

      {/* Spacious subtasks + notes body */}
      <div
        className="flex min-h-0 flex-1 cursor-text flex-col overflow-y-auto overscroll-y-contain bg-[var(--app-surface)] px-5 py-5 md:px-6"
        onClick={(e) => {
          if (e.target === e.currentTarget) notesRef.current?.focus();
        }}
      >
        {/* Lightweight 1-level checklist subtasks */}
        <section
          aria-label={t("subtask.heading", locale)}
          className={cn("mb-4 flex flex-col", subtaskTotal > 0 ? "gap-2 border-b border-border/60 pb-4" : "border-b border-border/45 pb-3")}
          onClick={(e) => e.stopPropagation()}
        >
          {subtaskTotal > 0 && (
            <>
              <div className="flex items-center justify-between text-[11px] font-semibold tracking-wider text-muted-foreground/85 uppercase">
                <span>{t("subtask.heading", locale)}</span>
                <span>{tf("subtask.progress", { done: subtaskDone, total: subtaskTotal }, locale)}</span>
              </div>
              <div className="h-[3px] w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-success transition-[width] duration-200"
                  style={{ width: `${subtaskPct}%` }}
                />
              </div>
              <ul className="flex flex-col gap-0.5">
                {task.subtasks.map((sub) => (
                  <li
                    key={sub.id}
                    className="group/sub flex items-center gap-2.5 rounded-lg px-1 py-1.5 transition-colors hover:bg-muted/50"
                  >
                    <Checkbox
                      checked={sub.done}
                      onCheckedChange={(checked) => void actions.updateSubtask(task.id, sub.id, { done: checked === true })}
                      aria-label={sub.title}
                      className="size-[17px] shrink-0 rounded-full md:size-4 md:rounded-[4px]"
                    >
                      <CheckboxIndicator />
                    </Checkbox>
                    <input
                      type="text"
                      defaultValue={sub.title}
                      maxLength={500}
                      aria-label={sub.title}
                      onBlur={(e) => {
                        const nextTitle = e.currentTarget.value.trim();
                        if (!nextTitle) {
                          e.currentTarget.value = sub.title;
                        } else if (nextTitle !== sub.title) {
                          void actions.updateSubtask(task.id, sub.id, { title: nextTitle });
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") e.currentTarget.blur();
                        if (e.key === "Escape") {
                          e.currentTarget.value = sub.title;
                          e.currentTarget.blur();
                        }
                      }}
                      className={cn(
                        "min-w-0 flex-1 bg-transparent text-[14px] leading-snug outline-none",
                        sub.done && "text-muted-foreground line-through",
                      )}
                    />
                    <button
                      type="button"
                      title={t("subtask.promote", locale)}
                      aria-label={t("subtask.promote", locale)}
                      onClick={() => void actions.promoteSubtask(task.id, sub.id)}
                      className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-70 transition-opacity hover:bg-muted hover:text-foreground pointer-fine:opacity-0 pointer-fine:group-hover/sub:opacity-100 pointer-fine:focus-visible:opacity-100"
                    >
                      <ArrowUpRightIcon className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      title={t("task.delete", locale)}
                      aria-label={`${t("task.delete", locale)} "${sub.title}"`}
                      onClick={() => void actions.deleteSubtask(task.id, sub.id)}
                      className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-70 transition-opacity hover:bg-destructive/10 hover:text-destructive pointer-fine:opacity-0 pointer-fine:group-hover/sub:opacity-100 pointer-fine:focus-visible:opacity-100"
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}

          <form onSubmit={(e) => void submitSubtask(e)} className="flex items-center gap-2 px-1">
            <PlusIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              ref={subtaskInputRef}
              type="text"
              value={subtaskDraft}
              maxLength={500}
              onChange={(e) => setSubtaskDraft(e.currentTarget.value)}
              onPaste={(e) => void onSubtaskPaste(e)}
              placeholder={t("subtask.addPlaceholder", locale)}
              aria-label={t("subtask.addPlaceholder", locale)}
              className="min-w-0 flex-1 bg-transparent py-1 text-[13.5px] text-foreground outline-none placeholder:text-muted-foreground/70"
            />
          </form>
        </section>

        <textarea
          ref={notesRef}
          rows={5}
          maxLength={4000}
          value={notesDraft}
          placeholder={t("task.notePlaceholder", locale)}
          aria-label={t("task.note", locale)}
          onFocus={() => {
            notesFocusedRef.current = true;
          }}
          onBlur={() => {
            notesFocusedRef.current = false;
            flushNotes();
          }}
          onChange={(e) => onNotesChange(e.currentTarget.value)}
          onKeyDown={onNotesKeyDown}
          className="min-h-[160px] w-full flex-none resize-none overflow-hidden bg-transparent text-[14.5px] leading-[1.65] text-foreground outline-none placeholder:text-muted-foreground/60"
        />

        {links.length > 0 && (
          <div className="mt-4 flex flex-col gap-1.5 border-t border-border/60 pt-3">
            <span className="text-[11px] font-semibold tracking-wider text-muted-foreground/80 uppercase">
              {t("task.links", locale)}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {links.map((href) => (
                <a
                  key={href}
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border/75 bg-muted/45 px-2.5 py-1 text-[12.5px] text-foreground/90 transition-colors hover:bg-muted hover:text-foreground"
                >
                  <ExternalLinkIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
                  <span className="truncate">{formatLinkLabel(href)}</span>
                </a>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Quiet footer: access info + created/activity metadata + quick delete */}
      <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-border/75 bg-[var(--app-detail-header)]/65 px-5 py-3 md:px-6">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-[12px] text-muted-foreground">{accessSummary}</span>
          <span className="truncate text-[11px] text-muted-foreground/75">{activityLine}</span>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`${t("task.delete", locale)} "${task.title}"`}
          title={t("task.delete", locale)}
          onClick={() => {
            onClose();
            void actions.deleteTask(task.id);
          }}
          className="size-8 shrink-0 rounded-full text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
        >
          <Trash2Icon className="size-4" />
        </Button>
      </footer>

      <DueDateDialog task={dueDateOpen ? task : null} onClose={() => setDueDateOpen(false)} />
    </div>
  );
}
