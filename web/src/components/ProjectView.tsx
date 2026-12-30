import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type FocusEvent,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { Input } from "@ui-sdk/react/input";
import {
  createMenuController,
  Menu,
  MenuContent,
  MenuItem,
  MenuItemIcon,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from "@ui-sdk/react/menu";
import {
  BellIcon,
  CalendarIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  EllipsisIcon,
  FileTextIcon,
  FlagIcon,
  FolderInputIcon,
  MoreHorizontalIcon,
  PanelLeftOpenIcon,
  PanelRightIcon,
  PencilIcon,
  PlusIcon,
  RepeatIcon,
  RotateCcwIcon,
  ShareIcon,
  Trash2Icon,
  UserCheckIcon,
  UserPlusIcon,
  XIcon,
} from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { confirm } from "@/components/ui/confirm";
import { toast } from "@/components/ui/toaster";
import { UserAvatar } from "@/components/ui/user-avatar";
import { AssigneeMenuItem } from "@/components/AssigneeMenuItem";
import { DueDateDialog } from "@/components/DueDateDialog";
import { ProjectGlyph } from "@/components/ProjectGlyph";
import { ProjectMenuItems, runProjectAction } from "@/components/ProjectMenu";
import { SortMenu } from "@/components/SortMenu";
import { ConnectionBadge } from "@/components/Sidebar";
import { ProjectImages } from "@/components/ImagesView";
import { ProjectLinks, useVisibleLinks } from "@/components/LinksView";
import { ProjectNotes } from "@/components/NoteList";
import { ProjectSectionHeader } from "@/components/ProjectSectionHeader";
import { TagFilterBanner } from "@/components/TagField";
import { matchesTag, tagKey, uniqueTags } from "../../../shared/tags.ts";
import { TaskItem } from "@/components/TaskItem";
import { addDaysIso, formatDueDate, localTimezone, todayIso } from "@/lib/dates";
import { t, tf, useLocale } from "@/lib/i18n";
import { projectColorVar } from "@/lib/project-style";
import { useCanSplitDetail } from "@/lib/media";
import { ensurePushSubscription } from "@/lib/push";
import { toggleSidebarKeepingFocus, useSidebarCollapsed } from "@/lib/sidebar";
import { storageGet, storageSet } from "@/lib/storage";
import { compareBySort } from "@/lib/task-sort";
import { actions, completedModeOf, displayName, displayNameOf, getState, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { parseQuickInput, type QuickTokenKind } from "../../../shared/quick-parse.ts";
import type { CompletedMode, Project, ProjectSortMode, Task, TaskPriority } from "../../../shared/types.ts";

const INLINE_DURATION = 24 * 60 * 60 * 1000;

const modeAnnouncement: Record<CompletedMode, string> = {
  section: "Completed tasks: in a section",
  inline: "Completed tasks: crossed out in place",
  hide: "Completed tasks: hidden",
};

/** Parse pasted multi-line text (plain projects, bullets, markdown checklists) into individual titles. */
function parsePastedLines(raw: string): string[] {
  if (!raw.includes("\n")) return [];
  const items = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, "").trim())
    .filter(Boolean)
    .map((line) => line.slice(0, 500));
  return items.length >= 2 ? items.slice(0, 50) : [];
}

function positionForInsert(orderedDesc: Task[], draggedId: number, insertIndex: number): number {
  const rest = orderedDesc.filter((task) => task.id !== draggedId);
  if (rest.length === 0) return Date.now();
  if (insertIndex <= 0) return rest[0]!.position + 1024;
  if (insertIndex >= rest.length) return rest[rest.length - 1]!.position - 1024;
  const above = rest[insertIndex - 1]!.position;
  const below = rest[insertIndex]!.position;
  return (above + below) / 2;
}

export function ProjectView({ project, onOpenProjects }: { project: Project; onOpenProjects: () => void }) {
  const { projects, tasks, notes, user, onlineUsers, flashing, settling, density, smartCapture, status, pendingOps, selectedTaskId, quickActions } = useStore();
  const locale = useLocale();
  const sidebarCollapsed = useSidebarCollapsed();
  const canSplit = useCanSplitDetail(sidebarCollapsed);
  const splitOpen = canSplit && selectedTaskId !== null && tasks.has(selectedTaskId);
  const mode = completedModeOf(project.id);
  const shared = project.members.length > 1;
  const compact = density === "compact";
  const addInput = useRef<HTMLInputElement>(null);
  const [mobileAddOpen, setMobileAddOpen] = useState(false);

  function startTask() {
    const input = addInput.current;
    // Phones hide the quick-add input until it is requested.
    if (input && input.getClientRects().length === 0) {
      flushSync(() => setMobileAddOpen(true));
    }
    addInput.current?.focus();
  }

  const [draft, setDraft] = useState("");
  const [draftDue, setDraftDue] = useState<string | null>(null);
  const [dismissedTokens, setDismissedTokens] = useState<ReadonlySet<QuickTokenKind>>(() => new Set());
  const sortKey = `projectSort:${project.id}`;
  const [sortMode, setSortMode] = useState<ProjectSortMode>(() => {
    const saved = storageGet(sortKey);
    return saved === "priority" || saved === "due" ? saved : "manual";
  });
  const [assigneeFilter, setAssigneeFilter] = useState<number | null>(null);
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const { links } = useVisibleLinks();
  const projectLinks = useMemo(() => (links ?? []).filter((link) => link.projectId === project.id), [links, project.id]);
  const projectNotes = useMemo(() => [...notes.values()].filter((note) => note.projectId === project.id), [notes, project.id]);
  const filterTags = useMemo(() => uniqueTags([
    ...[...tasks.values()].filter((task) => task.projectId === project.id).flatMap((task) => task.tags ?? []),
    ...projectNotes.flatMap((note) => note.tags ?? []),
    ...projectLinks.flatMap((link) => link.tags ?? []),
  ]).sort((a, b) => a.localeCompare(b, locale)), [tasks, projectNotes, projectLinks, project.id, locale]);
  const activeTag = tagFilter !== null && filterTags.some((tag) => tagKey(tag) === tagFilter) ? tagFilter : null;
  const shownNotes = projectNotes.filter((note) => matchesTag(note, activeTag));
  const shownLinks = projectLinks.filter((link) => matchesTag(link, activeTag));
  useEffect(() => { if (tagFilter !== null && activeTag === null) setTagFilter(null); }, [tagFilter, activeTag]);
  const [editingTaskId, setEditingTaskId] = useState<number | null>(null);
  const [dueDateTaskId, setDueDateTaskId] = useState<number | null>(null);
  const [taskMenu] = useState(() => createMenuController<Task>());
  const sectionKey = `completedOpen:${project.id}`;
  const [sectionOpen, setSectionOpen] = useState(() => storageGet(sectionKey) === "1");
  const [temporaryOpen, setTemporaryOpen] = useState<CompletedMode | null>(null);
  const expanded = mode === "section" ? sectionOpen : temporaryOpen === mode;
  const [, refreshTime] = useState(0);

  function toggleCompleted(next: boolean) {
    if (mode === "section") {
      setSectionOpen(next);
      storageSet(sectionKey, next ? "1" : "0");
    } else {
      setTemporaryOpen(next ? mode : null);
    }
  }

  // Drag-to-reorder state for open tasks.
  const [draggingId, setDraggingId] = useState<number | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{ id: number; edge: "before" | "after" } | null>(null);
  const dropIndicatorRef = useRef(dropIndicator);
  dropIndicatorRef.current = dropIndicator;

  // Mark project seen when opened.
  useEffect(() => {
    void actions.markProjectSeen(project.id);
  }, [project.id]);

  // Clear assignee filter if the filtered member leaves the project.
  const activeFilter = assigneeFilter !== null && project.members.some((m) => m.id === assigneeFilter) ? assigneeFilter : null;

  // Keyboard shortcut: `n` or `c` focuses the "Add a task" input when not typing.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const s = getState();
      if (s.dialog || s.commandOpen || s.shortcutsOpen) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const el = document.activeElement;
      if (el instanceof HTMLElement && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) {
        return;
      }
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      if (event.key === "n" || event.key === "c") {
        event.preventDefault();
        addInput.current?.focus();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  function changeSortMode(next: ProjectSortMode) {
    setSortMode(next);
    storageSet(sortKey, next === "manual" ? "" : next);
  }

  const { all, open, done } = useMemo(() => {
    const mine = [...tasks.values()].filter(
      (task) => task.projectId === project.id && (activeFilter === null || task.assignedTo === activeFilter),
    );
    // A task the local user just checked stays with the open ones for a moment.
    const isOpen = (task: Task) => !task.done || settling.has(task.id);
    const byPos = (a: Task, b: Task) => b.position - a.position || b.createdAt - a.createdAt;
    const bySelectedSort = compareBySort(sortMode, byPos);
    return {
      all: mine.toSorted(bySelectedSort),
      open: mine.filter(isOpen).sort(bySelectedSort),
      done: mine.filter((task) => !isOpen(task)).sort(byPos),
    };
  }, [tasks, settling, project.id, activeFilter, sortMode]);

  const now = Date.now();
  const keepInline = mode === "inline" && !expanded;
  const mainRows = keepInline
    ? all.filter(task => !task.done || settling.has(task.id) || task.updatedAt + INLINE_DURATION > now)
    : open;
  const nextExpiry = keepInline ? done.reduce((next, task) => {
    const expiry = task.updatedAt + INLINE_DURATION;
    return expiry > now ? Math.min(next, expiry) : next;
  }, Infinity) : Infinity;

  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const refresh = () => refreshTime(value => value + 1);
    const timer = window.setTimeout(refresh, Math.max(0, nextExpiry - Date.now()));
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [nextExpiry]);

  const otherProjects = useMemo(() => [...projects.values()].filter((l) => l.id !== project.id), [projects, project.id]);

  const parsedDraft = useMemo(
    () =>
      parseQuickInput(draft, {
        members: project.members,
        todayIso: todayIso(),
        locale,
        dismissed: dismissedTokens,
        enableSmartTokens: smartCapture,
      }),
    [draft, project.members, locale, dismissedTokens, smartCapture],
  );

  // If the user is typing something already sitting in Completed (e.g. groceries), offer 1-tap restore.
  const completedMatch = useMemo(() => {
    const q = parsedDraft.title.toLowerCase();
    if (!q) return null;
    return done.find((task) => task.title.toLowerCase() === q) ?? null;
  }, [parsedDraft.title, done]);

  const sharedSubtitle = useMemo(() => {
    if (!shared) return null;
    const peers = project.members.filter((m) => m.id !== user?.id);
    if (peers.length === 1) return tf("project.sharedWith", { names: displayName(peers[0]!) }, locale);
    if (peers.length === 2) {
      return tf("project.sharedWith", { names: `${displayName(peers[0]!)} & ${displayName(peers[1]!)}` }, locale);
    }
    return tf("project.membersCount", { n: project.members.length }, locale);
  }, [shared, project.members, user?.id, locale]);

  // Tell screen readers when the mode changes (not on first render).
  const [announcement, setAnnouncement] = useState("");
  const lastMode = useRef(mode);
  useEffect(() => {
    if (lastMode.current === mode) return;
    lastMode.current = mode;
    setAnnouncement(modeAnnouncement[mode]);
  }, [mode]);

  const focusFix = useFocusFixup(addInput);

  async function addTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = parsedDraft;
    if (!parsed.title) return;
    const raw = draft;
    const due = draftDue ?? parsed.dueDate;
    const dueTime = due ? parsed.dueTime : null;
    const reminderOffset = parsed.reminderOffsetMinutes ?? (dueTime ? 0 : null);
    const dueTz = due && (dueTime || reminderOffset !== null) ? localTimezone() : null;
    const reminders = due && reminderOffset !== null ? [{ offsetMinutes: reminderOffset }] : undefined;
    const assignedTo = parsed.assignee?.id ?? activeFilter;
    const priority = parsed.priority ?? 0;
    const recurrence = parsed.recurrence;
    if (reminders) void ensurePushSubscription().catch(() => {});
    setDraft("");
    setDraftDue(null);
    setDismissedTokens(new Set());
    const ok = await actions.addTask(project.id, parsed.title, {
      dueDate: due,
      dueTime,
      dueTz,
      priority,
      recurrence,
      reminders,
      assignedTo,
    });
    // Restore the typed text if the request failed and the user hasn't started typing again.
    if (!ok) {
      setDraft((cur) => (cur === "" ? raw : cur));
      setDraftDue((cur) => cur ?? due);
    }
  }

  async function onPaste(event: ClipboardEvent<HTMLInputElement>) {
    const raw = event.clipboardData.getData("text");
    const items = parsePastedLines(raw);
    if (items.length < 2) return;
    event.preventDefault();
    try {
      const count = await actions.addTasksBulk(project.id, items);
      toast.success(`Added ${count} tasks`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't add pasted tasks");
    }
  }

  async function clearCompleted() {
    const count = [...tasks.values()].filter(task => task.projectId === project.id && task.done).length;
    if (!count) return;
    if (
      await confirm({
        title: `Clear ${count} completed ${count === 1 ? "task" : "tasks"}?`,
        description: shared
          ? "Completed tasks will be removed from this project for everyone."
          : "Completed tasks will be removed from this project.",
        action: "Clear completed",
        destructive: true,
      })
    ) {
      await actions.clearCompleted(project.id);
    }
  }

  function runTaskAction(task: Task | undefined, value: string) {
    if (!task) return;
    if (value === "details") return actions.selectTask(task.id);
    if (value === "edit") return setEditingTaskId(task.id);
    if (value === "notes") return void actions.openTaskNote(task.id);
    if (value === "delete") return void actions.deleteTask(task.id);
    if (value === "due:today") return void actions.updateTask(task.id, { dueDate: todayIso() });
    if (value === "due:tomorrow") return void actions.updateTask(task.id, { dueDate: addDaysIso(1) });
    if (value === "due:next-week") return void actions.updateTask(task.id, { dueDate: addDaysIso(7) });
    if (value === "due:clear") return void actions.updateTask(task.id, { dueDate: null });
    if (value === "due:pick") return setDueDateTaskId(task.id);
    if (value.startsWith("prio:")) {
      const p = Number(value.slice(5)) as TaskPriority;
      if ([0, 1, 2, 3].includes(p)) return void actions.updateTask(task.id, { priority: p });
    }
    if (value === "assign:clear") return void actions.updateTask(task.id, { assignedTo: null });
    if (value.startsWith("assign:")) {
      const uid = Number(value.slice(7));
      return void actions.updateTask(task.id, { assignedTo: uid });
    }
    if (value.startsWith("move:")) {
      const targetId = Number(value.slice(5));
      const target = projects.get(targetId);
      if (!target || targetId === task.projectId) return;
      void actions.updateTask(task.id, { projectId: targetId }).then((ok) => {
        if (ok) toast.info(`Moved to "${target.name}"`, { description: task.title });
      });
    }
  }

  function startTaskDrag(task: Task, event: ReactPointerEvent<HTMLButtonElement>, sourceProject: Task[]) {
    if (event.button !== 0 || sourceProject.length < 2) return;
    const ul = event.currentTarget.closest("ul");
    if (!ul) return;
    event.preventDefault();
    setDraggingId(task.id);
    setDropIndicator(null);

    const onMove = (e: PointerEvent) => {
      const rows = [...ul.querySelectorAll<HTMLLIElement>(":scope > li[data-task-id]")];
      let hit: { id: number; edge: "before" | "after" } | null = null;
      for (const li of rows) {
        const rect = li.getBoundingClientRect();
        if (e.clientY >= rect.top && e.clientY <= rect.bottom) {
          const id = Number(li.dataset["taskId"]);
          if (id !== task.id) {
            hit = { id, edge: e.clientY < rect.top + rect.height / 2 ? "before" : "after" };
          }
          break;
        }
      }
      setDropIndicator(hit);
    };

    const onEnd = (event: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      const drop = dropIndicatorRef.current;
      setDraggingId(null);
      setDropIndicator(null);
      if (event.type === "pointercancel" || !drop) return;
      const rest = sourceProject.filter((item) => item.id !== task.id);
      const idx = rest.findIndex((item) => item.id === drop.id);
      if (idx < 0) return;
      const insertIndex = drop.edge === "before" ? idx : idx + 1;
      const nextPos = positionForInsert(sourceProject, task.id, insertIndex);
      actions.reorderTask(task.id, nextPos);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  }

  function moveTaskByKey(task: Task, direction: -1 | 1, sourceProject: Task[]) {
    const idx = sourceProject.findIndex((item) => item.id === task.id);
    const nextIdx = idx + direction;
    if (idx < 0 || nextIdx < 0 || nextIdx >= sourceProject.length) return;
    const nextPos = positionForInsert(sourceProject, task.id, nextIdx);
    actions.reorderTask(task.id, nextPos);
    setAnnouncement(`Moved "${task.title}" ${direction < 0 ? "up" : "down"}.`);
  }

  const reserveDragSpace =
    activeTag === null && sortMode === "manual" && activeFilter === null && (mainRows.length > 1 || (expanded && done.length > 1));

  const renderRow = (task: Task, reorderableProject?: Task[]) => {
    const canDrag = Boolean(sortMode === "manual" && reorderableProject && reorderableProject.length > 1 && activeFilter === null);
    const dragState =
      draggingId === task.id
        ? "dragging"
        : dropIndicator?.id === task.id
          ? dropIndicator.edge === "before"
            ? "drop-before"
            : "drop-after"
          : null;
    return (
      <TaskItem
        key={task.id}
        task={task}
        shared={shared}
        compact={compact}
        selected={selectedTaskId === task.id}
        accentColor={project.color ? projectColorVar(project.color) : undefined}
        onSelect={(opts) => actions.selectTask(task.id, opts)}
        flashing={flashing.has(task.id)}
        leaving={activeTag === null && mode !== "inline" && settling.get(task.id) === "leave"}
        menu={taskMenu}
        editing={editingTaskId === task.id}
        onStartEdit={() => setEditingTaskId(task.id)}
        onStopEdit={() => setEditingTaskId((cur) => (cur === task.id ? null : cur))}
        onOpenDueDate={() => setDueDateTaskId(task.id)}
        onAssigneeClick={(uid) => setAssigneeFilter((cur) => (cur === uid ? null : uid))}
        draggable={canDrag}
        reserveDragSpace={reserveDragSpace}
        dragState={dragState}
        onDragHandlePointerDown={canDrag ? (e) => startTaskDrag(task, e, reorderableProject!) : undefined}
        onMoveByKey={canDrag ? (dir) => moveTaskByKey(task, dir, reorderableProject!) : undefined}
        onAction={quickActions ? (value) => runTaskAction(task, value) : undefined}
      />
    );
  };

  const dueDateTask = dueDateTaskId !== null ? (tasks.get(dueDateTaskId) ?? null) : null;

  const memberAvatars = shared && (
    <div className="flex items-center -space-x-2" role="group" aria-label="Filter by member">
      {project.members.slice(0, 5).map((m) => {
        const selected = activeFilter === m.id;
        const online = m.id !== user?.id && onlineUsers.has(m.id);
        const name = displayName(m);
        const label = `${tf("people.filterBy", { name }, locale)}${online ? ` · ${t("people.online", locale)}` : ""}`;
        return (
          <button
            key={m.id}
            type="button"
            aria-pressed={selected}
            aria-label={label}
            title={`${name} (@${m.username})${online ? ` · ${t("people.online", locale)}` : ""}`}
            onClick={() => setAssigneeFilter((cur) => (cur === m.id ? null : m.id))}
            className={cn(
              "relative rounded-full transition-transform outline-none hover:z-10 hover:scale-105 active:scale-95 focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring",
              selected && "z-10",
            )}
          >
            <UserAvatar
              user={m}
              size="sm"
              className={cn(
                "ring-2",
                selected
                  ? "ring-[var(--app-tint)]"
                  : activeFilter !== null
                    ? "opacity-45 ring-[var(--app-canvas)] md:ring-background"
                    : "ring-[var(--app-canvas)] md:ring-background",
              )}
            />
            {online && (
              <span
                aria-hidden="true"
                className="absolute right-0 bottom-0 size-2 rounded-full bg-success ring-2 ring-[var(--app-canvas)] md:ring-background"
              />
            )}
          </button>
        );
      })}
      {project.members.length > 5 && (
        <button
          type="button"
          onClick={() => actions.openDialog("share", project.id)}
          className="inline-flex size-6 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground ring-2 ring-[var(--app-canvas)] md:ring-background"
          aria-label={`${project.members.length} members`}
        >
          +{project.members.length - 5}
        </button>
      )}
    </div>
  );

  return (
    <div
      className={cn(
        "task-view mx-auto flex w-full flex-col gap-4 px-4 pt-0 pb-6 md:gap-6",
        splitOpen ? "max-w-none md:px-6 md:py-6" : "max-w-[960px] md:px-8 md:py-8",
      )}
    >
      {/* Mobile iOS 26 fixed floating Liquid Glass top bar: < Projects on left, Share/Options + Create Task on right */}
      <div className="ios-mobile-topbar flex items-center justify-between gap-3 md:hidden">
        <button
          type="button"
          onClick={onOpenProjects}
          className="ios-glass-pill liquid-glass"
        >
          <ChevronLeftIcon aria-hidden="true" className="size-5 stroke-[2.15]" />
          <span>{t("nav.projects", locale)}</span>
        </button>

        <div className="ios-glass-cluster liquid-glass">
          <SortMenu
            value={sortMode} onChange={changeSortMode} iconOnly triggerClassName="ios-glass-icon-btn"
            tags={filterTags} activeTag={activeTag} onTagChange={setTagFilter} tagPlace={project.id}
          />
          <button
            type="button"
            className="ios-glass-icon-btn"
            aria-label={t("project.share", locale)}
            onClick={() => actions.openDialog("share", project.id)}
          >
            <ShareIcon aria-hidden="true" />
          </button>
          <Menu presentation="auto" onAction={(value) => void runProjectAction(project, value)}>
            <MenuTrigger aria-label="Project options" className="ios-glass-icon-btn">
              <EllipsisIcon aria-hidden="true" />
            </MenuTrigger>
            <MenuContent align="end" collisionPadding={8}>
              <ProjectMenuItems project={project} />
            </MenuContent>
          </Menu>
        </div>
      </div>

      <header className="flex flex-col gap-2">
        {/* Title + desktop actions row */}
        <div className="flex items-center gap-2">
          {sidebarCollapsed && (
            <Button
              variant="ghost"
              size="icon"
              data-sidebar-toggle="expand"
              aria-label={t("sidebar.show", locale)}
              title={`${t("sidebar.show", locale)} (⌘B)`}
              onClick={toggleSidebarKeepingFocus}
              className="-ml-2 hidden md:inline-flex"
            >
              <PanelLeftOpenIcon />
            </Button>
          )}
          <h1
            tabIndex={-1}
            data-list-heading
            className="flex min-w-0 flex-1 items-center gap-2 text-2xl leading-tight font-semibold tracking-[-0.03em] outline-none md:text-2xl md:font-semibold md:tracking-[-0.025em]"
          >
            {(project.icon || project.color) && <ProjectGlyph project={project} size="lg" fallback={null} />}
            <span className="truncate">{project.name}</span>
          </h1>

          {/* Desktop-only header controls */}
          <div className="hidden items-center gap-2 md:flex">
            <SortMenu value={sortMode} onChange={changeSortMode} tags={filterTags} activeTag={activeTag} onTagChange={setTagFilter} tagPlace={project.id} />
            <Button variant="outline" size="sm" onClick={() => actions.openDialog("share", project.id)}>
              <UserPlusIcon />
              <span>{t("project.share", locale)}</span>
            </Button>
            <Menu presentation="auto" onAction={(value) => void runProjectAction(project, value)}>
              <MenuTrigger aria-label="Project options" className={buttonVariants({ variant: "ghost", size: "icon-sm" })}>
                <MoreHorizontalIcon />
              </MenuTrigger>
              <MenuContent align="end" collisionPadding={8}>
                <ProjectMenuItems project={project} />
              </MenuContent>
            </Menu>
          </div>
        </div>

        {project.description && (
          <p className="max-w-2xl whitespace-pre-wrap text-sm leading-snug text-muted-foreground">
            {project.description}
          </p>
        )}

        {/* Members & shared subtitle cleanly placed underneath the title */}
        {shared && (
          <div className="flex flex-wrap items-center gap-2">
            {memberAvatars}
            {sharedSubtitle && (
              <button
                type="button"
                onClick={() => actions.openDialog("share", project.id)}
                className="inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground active:opacity-60"
              >
                <span>{sharedSubtitle}</span>
                <ChevronRightIcon aria-hidden="true" className="size-3.5 opacity-60 md:hidden" />
              </button>
            )}
          </div>
        )}

        {(status !== "live" || pendingOps > 0) && (
          <div className="flex md:hidden">
            <ConnectionBadge status={status} pendingOps={pendingOps} className="ml-0" />
          </div>
        )}
      </header>

      {activeFilter !== null && (
        <div className="flex items-center justify-between gap-2 rounded-xl bg-[var(--app-surface)] px-3 py-2 text-xs md:rounded-lg md:border md:bg-muted/40">
          <span className="text-muted-foreground">
            {t("people.showingAssigned", locale)}{" "}
            <span className="font-medium text-foreground">{displayNameOf(activeFilter, t("common.deletedUser", locale))}</span>
          </span>
          <button
            type="button"
            className="inline-flex items-center gap-1 font-medium text-[var(--app-tint)]"
            onClick={() => setAssigneeFilter(null)}
          >
            <XIcon className="size-3.5" />
            {t("task.clearFilter", locale)}
          </button>
        </div>
      )}

      <TagFilterBanner tags={filterTags} active={activeTag} onClear={() => setTagFilter(null)} projectId={project.id} />

      <ProjectNotes projectIds={[project.id]} tag={activeTag} />
      <ProjectLinks projectIds={[project.id]} tag={activeTag} />
      {activeTag === null && <ProjectImages projectIds={[project.id]} />}

      {activeTag !== null ? (
        <div className="flex flex-col gap-3" {...focusFix}>
          {all.some((task) => matchesTag(task, activeTag)) ? (
            <section className="flex flex-col gap-2">
              <ProjectSectionHeader title={t("project.tasks", locale)} />
              <TaskCard label={t("project.tasks", locale)}>{all.filter((task) => matchesTag(task, activeTag)).map((task) => renderRow(task))}</TaskCard>
            </section>
          ) : !shownNotes.length && !shownLinks.length ? (
            <p role="status" className="py-6 text-center text-sm text-muted-foreground">{t("tags.empty", locale)}</p>
          ) : null}
        </div>
      ) : (
      <section className="flex flex-col gap-2" aria-label={t("project.tasks", locale)}>
        <ProjectSectionHeader
          title={t("project.tasks", locale)}
          action={{ label: t("task.new", locale), onClick: startTask }}
        />
        <div className="flex flex-col gap-4 md:gap-6">
          {/* Inline composer: shown by default on desktop, and on phones when requested from the section header. */}
          <div className={cn("flex-col gap-2 md:flex", mobileAddOpen ? "flex" : "hidden")}>
            <form onSubmit={addTask} className="relative">
              <PlusIcon
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                ref={addInput}
                name="title"
                value={draft}
                onChange={(e) => {
                  setDraft(e.currentTarget.value);
                  if (dismissedTokens.size > 0) setDismissedTokens(new Set());
                }}
                onPaste={onPaste}
                placeholder={shared ? t("task.addPlaceholderShared", locale) : t("task.addPlaceholder", locale)}
                aria-label={t("task.new", locale)}
                maxLength={500}
                autoComplete="off"
                className={cn(
                  "h-10 w-full rounded-lg border-border/80 bg-[var(--app-canvas)] pl-8 pr-12 text-sm shadow-none transition-colors focus-visible:bg-background",
                  draft.trim() && "pr-24",
                )}
              />
              <div className="absolute top-1/2 right-1.5 flex -translate-y-1/2 items-center gap-1">
                <Menu
                  onAction={(v) => {
                    if (v === "today") setDraftDue(todayIso());
                    else if (v === "tomorrow") setDraftDue(addDaysIso(1));
                    else if (v === "next-week") setDraftDue(addDaysIso(7));
                    else if (v === "clear") setDraftDue(null);
                  }}
                >
                  <MenuTrigger
                    aria-label={draftDue ? `${t("task.dueDate", locale)}: ${formatDueDate(draftDue, locale).label}` : t("task.dueDate", locale)}
                    className={buttonVariants({
                      variant: "ghost",
                      size: "icon-sm",
                      className: cn("size-7", draftDue ? "text-[var(--app-tint)]" : "text-muted-foreground"),
                    })}
                  >
                    <CalendarIcon />
                  </MenuTrigger>
                  <MenuContent align="end" collisionPadding={8}>
                    <MenuItem value="today">{t("task.dueToday", locale)}</MenuItem>
                    <MenuItem value="tomorrow">{t("task.dueTomorrow", locale)}</MenuItem>
                    <MenuItem value="next-week">{t("task.dueNextWeek", locale)}</MenuItem>
                    {draftDue && (
                      <>
                        <MenuSeparator />
                        <MenuItem value="clear">{t("task.dueClear", locale)}</MenuItem>
                      </>
                    )}
                  </MenuContent>
                </Menu>
                {draft.trim() && (
                  <Button type="submit" size="sm" className="h-7 px-3 text-xs">
                    {t("task.add", locale)}
                  </Button>
                )}
              </div>
            </form>

            {(draftDue || parsedDraft.tokens.length > 0) && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {draftDue && (
                  <span className="inline-flex items-center gap-1 rounded-full border bg-muted/40 px-3 py-1 text-foreground">
                    <CalendarIcon aria-hidden="true" className="size-3" />
                    {formatDueDate(draftDue, locale).label}
                    <button
                      type="button"
                      aria-label={t("task.dueClear", locale)}
                      onClick={() => setDraftDue(null)}
                      className="ml-1 rounded hover:text-destructive"
                    >
                      <XIcon className="size-3" />
                    </button>
                  </span>
                )}
                {parsedDraft.tokens.map((tok) => {
                  if (tok.kind === "date" && draftDue) return null;
                  const Icon =
                    tok.kind === "date"
                      ? CalendarIcon
                      : tok.kind === "time"
                        ? ClockIcon
                        : tok.kind === "reminder"
                          ? BellIcon
                          : tok.kind === "recurrence"
                            ? RepeatIcon
                            : tok.kind === "priority"
                              ? FlagIcon
                              : UserCheckIcon;
                  const toneCls =
                    tok.kind === "priority"
                      ? parsedDraft.priority === 3
                        ? "border-[var(--project-red)]/35 bg-[var(--project-red)]/10 text-[var(--project-red)]"
                        : parsedDraft.priority === 2
                          ? "border-[var(--project-orange)]/35 bg-[var(--project-orange)]/10 text-[var(--project-orange)]"
                          : "border-[var(--project-blue)]/35 bg-[var(--project-blue)]/10 text-[var(--project-blue)]"
                      : "border-border bg-muted/45 text-foreground";
                  return (
                    <span key={tok.kind} className={cn("inline-flex items-center gap-1 rounded-full border px-3 py-1 font-medium", toneCls)}>
                      <Icon aria-hidden="true" className="size-3" />
                      <span>{tok.label}</span>
                      <button
                        type="button"
                        aria-label={`${t("task.clear", locale)} ${tok.raw}`}
                        onClick={() => setDismissedTokens((cur) => new Set(cur).add(tok.kind))}
                        className="ml-1 rounded opacity-70 hover:opacity-100"
                      >
                        <XIcon className="size-3" />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}

            {completedMatch && (
              <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-1 text-xs text-muted-foreground">
                <span className="truncate">{tf("task.alreadyCompleted", { title: completedMatch.title }, locale)}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 shrink-0 px-2 text-xs text-foreground"
                  onClick={() => {
                    actions.checkTask(completedMatch.id, false);
                    setDraft("");
                    addInput.current?.focus();
                  }}
                >
                  <RotateCcwIcon className="size-3.5" />
                  {t("task.restore", locale)}
                </Button>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-6" {...focusFix}>
            {all.length === 0 ? (
              <div className="flex flex-col items-center gap-1 py-12 text-center">
                <p className="text-base font-medium text-foreground">
                  {activeFilter !== null
                    ? tf("people.noneAssigned", { name: displayNameOf(activeFilter, t("common.deletedUser", locale)) }, locale)
                    : t("task.empty", locale)}
                </p>
                {activeFilter === null && <p className="text-sm text-muted-foreground">{t("task.emptyHint", locale)}</p>}
              </div>
            ) : (
              <>
                {mainRows.length > 0 ? (
                  <TaskCard label="Tasks">
                    {mainRows.map((task) => renderRow(task, mainRows))}
                  </TaskCard>
                ) : (
                  <p className="py-6 text-center text-base text-muted-foreground">{t("task.allDone", locale)}</p>
                )}
                {done.length > 0 && (
                  <CompletedSection open={expanded} onOpenChange={toggleCompleted} count={done.length} onClear={() => void clearCompleted()}>
                    {done.map((task) => renderRow(task, done))}
                  </CompletedSection>
                )}
              </>
            )}
          </div>

        </div>
      </section>
      )}

      <Menu
        controller={taskMenu}
        presentation="auto"
        onAction={(value) => runTaskAction(tasks.get(taskMenu.getPayload()?.id ?? -1), value)}
      >
        <MenuContent<Task> align="end" collisionPadding={8}>
          {(s) => {
            const live = s.payload && tasks.get(s.payload.id);
            if (!live) return null;
            return (
              <>
                <MenuItem value="details">
                  <MenuItemIcon>
                    <PanelRightIcon />
                  </MenuItemIcon>
                  {t("task.details", locale)}
                </MenuItem>
                <MenuItem value="edit">
                  <MenuItemIcon>
                    <PencilIcon />
                  </MenuItemIcon>
                  {t("task.edit", locale)}
                </MenuItem>
                <MenuItem value="notes">
                  <MenuItemIcon>
                    <FileTextIcon />
                  </MenuItemIcon>
                  {live.noteId !== null ? t("notes.open", locale) : t("notes.createForTask", locale)}
                </MenuItem>
                <MenuSub>
                  <MenuSubTrigger className="after:hidden">
                    <MenuItemIcon>
                      <CalendarIcon />
                    </MenuItemIcon>
                    {t("task.dueDate", locale)}
                    <MenuItemIcon mirror className="ml-auto text-muted-foreground">
                      <ChevronRightIcon />
                    </MenuItemIcon>
                  </MenuSubTrigger>
                  <MenuSubContent collisionPadding={8}>
                    <MenuItem value="due:today">{t("task.dueToday", locale)}</MenuItem>
                    <MenuItem value="due:tomorrow">{t("task.dueTomorrow", locale)}</MenuItem>
                    <MenuItem value="due:next-week">{t("task.dueNextWeek", locale)}</MenuItem>
                    <MenuItem value="due:pick">{t("task.duePick", locale)}</MenuItem>
                    {live.dueDate && (
                      <>
                        <MenuSeparator />
                        <MenuItem value="due:clear">
                          <MenuItemIcon>
                            <XIcon />
                          </MenuItemIcon>
                          {t("task.dueClear", locale)}
                        </MenuItem>
                      </>
                    )}
                  </MenuSubContent>
                </MenuSub>
                <MenuSub>
                  <MenuSubTrigger className="after:hidden">
                    <MenuItemIcon>
                      <FlagIcon />
                    </MenuItemIcon>
                    {t("prio.label", locale)}
                    <MenuItemIcon mirror className="ml-auto text-muted-foreground">
                      <ChevronRightIcon />
                    </MenuItemIcon>
                  </MenuSubTrigger>
                  <MenuSubContent collisionPadding={8}>
                    <MenuItem value="prio:3" className="text-[var(--project-red)]">
                      !!! {t("prio.high", locale)}
                      {live.priority === 3 && <CheckIcon aria-hidden="true" className="ml-auto size-3.5" />}
                    </MenuItem>
                    <MenuItem value="prio:2" className="text-[var(--project-orange)]">
                      !! {t("prio.medium", locale)}
                      {live.priority === 2 && <CheckIcon aria-hidden="true" className="ml-auto size-3.5" />}
                    </MenuItem>
                    <MenuItem value="prio:1" className="text-[var(--project-blue)]">
                      ! {t("prio.low", locale)}
                      {live.priority === 1 && <CheckIcon aria-hidden="true" className="ml-auto size-3.5" />}
                    </MenuItem>
                    {live.priority > 0 && (
                      <>
                        <MenuSeparator />
                        <MenuItem value="prio:0">
                          <MenuItemIcon>
                            <XIcon />
                          </MenuItemIcon>
                          {t("prio.none", locale)}
                        </MenuItem>
                      </>
                    )}
                  </MenuSubContent>
                </MenuSub>
                {shared && (
                  <MenuSub>
                    <MenuSubTrigger className="after:hidden">
                      <MenuItemIcon>
                        <UserCheckIcon />
                      </MenuItemIcon>
                      {t("task.assignTo", locale)}
                      <MenuItemIcon mirror className="ml-auto text-muted-foreground">
                        <ChevronRightIcon />
                      </MenuItemIcon>
                    </MenuSubTrigger>
                    <MenuSubContent collisionPadding={8}>
                      {project.members.map((m) => (
                        <AssigneeMenuItem key={m.id} member={m} checked={live.assignedTo === m.id} />
                      ))}
                      {live.assignedTo !== null && (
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
                    </MenuSubContent>
                  </MenuSub>
                )}
                {otherProjects.length > 0 && (
                  <MenuSub>
                    <MenuSubTrigger className="after:hidden">
                      <MenuItemIcon>
                        <FolderInputIcon />
                      </MenuItemIcon>
                      {t("task.moveTo", locale)}
                      <MenuItemIcon mirror className="ml-auto text-muted-foreground">
                        <ChevronRightIcon />
                      </MenuItemIcon>
                    </MenuSubTrigger>
                    <MenuSubContent collisionPadding={8}>
                      {otherProjects.map((target) => (
                        <MenuItem key={target.id} value={`move:${target.id}`}>
                          <MenuItemIcon>
                            <ProjectGlyph project={target} />
                          </MenuItemIcon>
                          {target.name}
                        </MenuItem>
                      ))}
                    </MenuSubContent>
                  </MenuSub>
                )}
                <MenuSeparator />
                <MenuItem value="delete" destructive>
                  <MenuItemIcon>
                    <Trash2Icon />
                  </MenuItemIcon>
                  {t("task.delete", locale)}
                </MenuItem>
              </>
            );
          }}
        </MenuContent>
      </Menu>

      <DueDateDialog task={dueDateTask} onClose={() => setDueDateTaskId(null)} />

      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}

function TaskCard({
  label,
  className,
  projectRef,
  children,
}: {
  label: string;
  className?: string;
  projectRef?: RefObject<HTMLUListElement | null>;
  children: ReactNode;
}) {
  return (
    <div className={cn("task-list-group", className)}>
      <ul ref={projectRef} className="task-list-ul" aria-label={label}>
        {children}
      </ul>
    </div>
  );
}

function CompletedSection({
  open, onOpenChange, count, onClear, children,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  count: number;
  onClear: () => void;
  children: ReactNode;
}) {
  const locale = useLocale();
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <div className="flex items-center justify-between gap-2 px-1 md:px-0">
        <CollapsibleTrigger className="inline-flex items-center gap-2 py-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase hover:text-foreground">
          <ChevronRightIcon aria-hidden="true" className={cn("size-3.5 transition-transform", open && "rotate-90")} />
          <span>
            {t("task.completed", locale)} · {count}
          </span>
        </CollapsibleTrigger>
        <button
          type="button"
          className="text-sm font-medium text-muted-foreground hover:text-destructive md:text-xs"
          onClick={onClear}
        >
          {t("task.clear", locale)}
        </button>
      </div>
      <CollapsiblePanel>
        <TaskCard label={t("task.completed", locale)} className="mt-2">
          {children}
        </TaskCard>
      </CollapsiblePanel>
    </Collapsible>
  );
}

type FocusedRow = { row: HTMLElement; project: HTMLElement; index: number };

/**
 * When the focused task row leaves the DOM (checked into another section, hidden, removed by
 * someone else), focus the next row, else the previous one, else the "Add a task" input.
 * Spread the returned handlers on the element around the task projects.
 */
function useFocusFixup(fallback: RefObject<HTMLInputElement | null>) {
  const focused = useRef<FocusedRow | null>(null);

  useLayoutEffect(() => {
    const f = focused.current;
    if (!f || f.row.isConnected) return;
    focused.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const rows = f.project.isConnected ? [...f.project.querySelectorAll<HTMLElement>(":scope > li[data-task-id]")] : [];
    (rows[f.index] ?? rows[f.index - 1] ?? fallback.current)?.focus();
  });

  return {
    onFocus(e: FocusEvent) {
      const row = (e.target as HTMLElement).closest<HTMLElement>("li[data-task-id]");
      const project = row?.parentElement;
      focused.current = row && project ? { row, project, index: [...project.children].indexOf(row) } : null;
    },
    onBlur(e: FocusEvent) {
      if (e.relatedTarget && e.currentTarget.contains(e.relatedTarget)) return; // onFocus takes over
      const row = focused.current?.row;
      // A blur caused by the row's removal keeps the record, so the layout effect can move focus.
      queueMicrotask(() => {
        if (row?.isConnected && focused.current?.row === row) focused.current = null;
      });
    },
  };
}
