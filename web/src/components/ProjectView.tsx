import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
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
} from "@ui-sdk/react/menu";
import {
  CalendarIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FileTextIcon,
  FlagIcon,
  FolderInputIcon,
  PanelLeftOpenIcon,
  PanelRightIcon,
  PencilIcon,
  PlusIcon,
  SettingsIcon,
  ShareIcon,
  Trash2Icon,
  UserCheckIcon,
  UserPlusIcon,
  XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirm } from "@/components/ui/confirm";
import { toast } from "@/components/ui/toaster";
import { UserAvatar } from "@/components/ui/user-avatar";
import { AssigneeMenuItem } from "@/components/AssigneeMenuItem";
import { DueDateDialog } from "@/components/DueDateDialog";
import { ProjectTitle } from "@/components/ProjectTitle";
import { AddMenu, AddMore, EmptyProject } from "@/components/ProjectAdd";
import { ProjectMural, ProjectViewChips } from "@/components/ProjectMural";
import { ProjectGlyph } from "@/components/ProjectGlyph";
import { SortMenu } from "@/components/SortMenu";
import { ConnectionBadge } from "@/components/Sidebar";
import { ImageGrid, useImageViewer, useVisibleImages } from "@/components/ImagesView";
import { useVisibleLinks } from "@/components/LinksView";
import { CoverIcon, PageCover } from "@/components/PageCover";
import { TagFilterBanner } from "@/components/TagField";
import { matchesTag, tagKey, uniqueTags } from "../../../shared/tags.ts";
import { TaskComposer } from "@/components/TaskComposer";
import { TaskItem } from "@/components/TaskItem";
import { addDaysIso, todayIso } from "@/lib/dates";
import { t, tf, useLocale } from "@/lib/i18n";
import { parseProjectView, projectViews, shownView, type ProjectKind, type ProjectViewName } from "@/lib/project-mural";
import { projectColorVar } from "@/lib/project-style";
import { useCanSplitDetail, useIsMobile } from "@/lib/media";
import { toggleSidebarKeepingFocus, useSidebarCollapsed } from "@/lib/sidebar";
import { storageGet, storageSet } from "@/lib/storage";
import { compareBySort } from "@/lib/task-sort";
import { actions, completedModeOf, displayName, displayNameOf, getState, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { CompletedMode, Project, ProjectSortMode, Task, TaskPriority } from "../../../shared/types.ts";

const INLINE_DURATION = 24 * 60 * 60 * 1000;

const modeAnnouncement: Record<CompletedMode, string> = {
  section: "Completed tasks: in a section",
  inline: "Completed tasks: crossed out in place",
  hide: "Completed tasks: hidden",
};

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
  const { projects, tasks, notes, user, onlineUsers, flashing, settling, density, status, pendingOps, selectedTaskId, quickActions, revealTasksOf } = useStore();
  const locale = useLocale();
  const sidebarCollapsed = useSidebarCollapsed();
  const canSplit = useCanSplitDetail(sidebarCollapsed);
  const splitOpen = canSplit && selectedTaskId !== null && tasks.has(selectedTaskId);
  const mode = completedModeOf(project.id);
  const shared = project.members.length > 1;
  const compact = density === "compact";
  const isMobile = useIsMobile();
  const projectTasks = useMemo(() => [...tasks.values()].filter((task) => task.projectId === project.id), [tasks, project.id]);
  const hasTasks = projectTasks.length > 0;

  const sortKey = `projectSort:${project.id}`;
  const [sortMode, setSortMode] = useState<ProjectSortMode>(() => {
    const saved = storageGet(sortKey);
    return saved === "priority" || saved === "due" ? saved : "manual";
  });
  const [assigneeFilter, setAssigneeFilter] = useState<number | null>(null);
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const startTask = useCallback(() => {
    setTagFilter(null); // the new task may not have the tag
    if (isMobile) setAssigneeFilter(null); // the phone's form doesn't assign it to the person filtered by
    actions.setCaptureOpen(true);
  }, [isMobile]);
  const { links, failed: linksFailed } = useVisibleLinks();
  const { images, failed: imagesFailed } = useVisibleImages();
  const projectLinks = useMemo(() => (links ?? []).filter((link) => link.projectId === project.id), [links, project.id]);
  const projectNotes = useMemo(() => [...notes.values()].filter((note) => note.projectId === project.id), [notes, project.id]);
  const projectImages = useMemo(() => (images ?? []).filter((image) => image.projectId === project.id), [images, project.id]);
  const { viewer, onOpen: openImage } = useImageViewer(images);
  const filterTags = useMemo(() => uniqueTags([
    ...projectTasks.flatMap((task) => task.tags ?? []),
    ...projectNotes.flatMap((note) => note.tags ?? []),
    ...projectLinks.flatMap((link) => link.tags ?? []),
  ]).sort((a, b) => a.localeCompare(b, locale)), [projectTasks, projectNotes, projectLinks, locale]);
  // Links and images load on their own: don't call the project empty before they arrive.
  const isEmpty =
    !hasTasks && projectNotes.length === 0 && projectLinks.length === 0 && projectImages.length === 0 &&
    (links !== null || linksFailed) && (images !== null || imagesFailed);

  // The view: the one last chosen here (on this device), or for a moment the list, to show some of its tasks.
  const viewKey = `projectView:${project.id}`;
  const [savedView, setSavedView] = useState(() => parseProjectView(storageGet(viewKey)));
  const [showingTasks, setShowingTasks] = useState(false);
  if (revealTasksOf === project.id && !showingTasks) setShowingTasks(true);
  const kinds = new Set<ProjectKind>();
  if (hasTasks) kinds.add("tasks");
  if (projectImages.length > 0 || (savedView === "images" && images === null && !imagesFailed)) kinds.add("images");
  if (projectNotes.length > 0) kinds.add("notes");
  if (projectLinks.length > 0 || (savedView === "links" && links === null && !linksFailed)) kinds.add("links");
  const view = shownView(showingTasks ? "tasks" : savedView, kinds);
  // The first one is kept too: a list of tasks doesn't turn into a mural when it gets its first note.
  if (savedView === null && !showingTasks && links !== null && images !== null && kinds.size > 0) setSavedView(view);
  useEffect(() => { if (savedView !== null) storageSet(viewKey, savedView); }, [viewKey, savedView]);

  function changeView(next: ProjectViewName) {
    setSavedView(next);
    setShowingTasks(false);
    if (next !== "tasks") setAssigneeFilter(null);
  }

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

  // Keyboard shortcut: `n` or `c` opens the new-task form when not typing.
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
        startTask();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [startTask]);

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

  const shownTasks = all.filter((task) => matchesTag(task, activeTag));
  const nothingTagged = activeTag !== null && {
    all: !shownTasks.length && !shownNotes.length && !shownLinks.length,
    tasks: !shownTasks.length,
    images: true, // they have no tags
    notes: !shownNotes.length,
    links: !shownLinks.length,
  }[view];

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

  const focusFix = useFocusFixup();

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
            disabled={!hasTasks}
            onClick={() => {
              setAssigneeFilter((cur) => (cur === m.id ? null : m.id));
              setShowingTasks(true);
            }}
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
    <>
    <PageCover cover={project.cover} onChange={(cover) => void actions.updateProject(project.id, { cover }).catch(() => {})} />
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
          {(view === "tasks" || filterTags.length > 0) && (
            <SortMenu
              value={sortMode} onChange={changeSortMode} iconOnly triggerClassName="ios-glass-icon-btn" tagsOnly={view !== "tasks"}
              tags={filterTags} activeTag={activeTag} onTagChange={setTagFilter} tagPlace={project.id}
            />
          )}
          <button
            type="button"
            className="ios-glass-icon-btn"
            aria-label={t("project.share", locale)}
            onClick={() => actions.openDialog("share", project.id)}
          >
            <ShareIcon aria-hidden="true" />
          </button>
          <button
            type="button" className="ios-glass-icon-btn" aria-label={t("projectSettings.title", locale)}
            onClick={() => actions.openDialog("settings", project.id)}
          >
            <SettingsIcon aria-hidden="true" />
          </button>
        </div>
      </div>

      <header className="flex flex-col gap-2">
        {project.cover && project.icon && <CoverIcon icon={project.icon} />}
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
          <ProjectTitle project={project} />

          {/* Desktop-only header controls */}
          <div className="hidden items-center gap-2 md:flex">
            {(view === "tasks" || filterTags.length > 0) && (
              <SortMenu
                value={sortMode} onChange={changeSortMode} tagsOnly={view !== "tasks"}
                tags={filterTags} activeTag={activeTag} onTagChange={setTagFilter} tagPlace={project.id}
              />
            )}
            <Button variant="outline" size="sm" onClick={() => actions.openDialog("share", project.id)}>
              <UserPlusIcon />
              <span>{t("project.share", locale)}</span>
            </Button>
            <AddMenu project={project} onTask={startTask} />
            <Button
              variant="ghost" size="icon-sm" aria-label={t("projectSettings.title", locale)} title={t("projectSettings.title", locale)}
              onClick={() => actions.openDialog("settings", project.id)}
            >
              <SettingsIcon />
            </Button>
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

      <ProjectViewChips views={projectViews(kinds)} value={view} onChange={changeView} />

      {isEmpty ? (
        <EmptyProject project={project} onTask={startTask} />
      ) : nothingTagged ? (
        <p role="status" className="py-6 text-center text-sm text-muted-foreground">{t("tags.empty", locale)}</p>
      ) : view === "images" ? (
        <section aria-label={t("nav.images", locale)}><ImageGrid images={projectImages} onOpen={openImage} /></section>
      ) : view !== "tasks" ? (
        <div {...focusFix}>
          <ProjectMural
            tasks={projectTasks}
            notes={view === "links" ? [] : shownNotes}
            links={view === "notes" ? [] : shownLinks}
            images={view === "all" && activeTag === null ? projectImages : []}
            taskSummary={view === "all" && shownTasks.length > 0 ? { tasks: shownTasks, onAll: () => changeView("tasks") } : undefined}
            onOpenImage={(id) => openImage(id, projectImages)}
          />
        </div>
      ) : (
        <section className="flex flex-col gap-4 md:gap-3" aria-label={t("project.tasks", locale)}>
          <button
            type="button" onClick={startTask}
            className="hidden h-10 items-center gap-2 rounded-lg border bg-[var(--app-canvas)] px-3 text-left text-sm text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:flex"
          >
            <PlusIcon aria-hidden="true" className="size-4" />
            {t("task.new", locale)}
            <kbd aria-hidden="true" className="ml-auto rounded border bg-muted px-1 font-mono text-xs">N</kbd>
          </button>
          <div className="flex flex-col gap-6" {...focusFix}>
            {activeTag !== null ? (
              <TaskCard label={t("project.tasks", locale)}>{shownTasks.map((task) => renderRow(task))}</TaskCard>
            ) : all.length === 0 ? (
              <p className="py-12 text-center text-base font-medium text-foreground">
                {tf("people.noneAssigned", { name: displayNameOf(activeFilter, t("common.deletedUser", locale)) }, locale)}
              </p>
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
                  <CompletedSection
                    open={expanded} onOpenChange={toggleCompleted} count={done.length}
                    onUncheck={activeFilter === null ? () => void actions.uncheckAll(project.id) : undefined}
                    onClear={() => void clearCompleted()}
                  >
                    {done.map((task) => renderRow(task, done))}
                  </CompletedSection>
                )}
              </>
            )}
          </div>
          {kinds.size === 1 && links !== null && images !== null && <AddMore project={project} onTask={startTask} />}
        </section>
      )}
      {viewer}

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

      {!isMobile && <TaskComposer project={project} defaultAssignee={activeFilter} />}
      <DueDateDialog task={dueDateTask} onClose={() => setDueDateTaskId(null)} />

      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </div>
    </>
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
  open, onOpenChange, count, onUncheck, onClear, children,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  count: number;
  /** Reopens every completed task of the project, so it isn't offered while only some are shown. */
  onUncheck?: () => void;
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
        <div className="flex items-center gap-5 text-sm font-medium text-muted-foreground md:text-xs">
          {onUncheck && (
            <button type="button" className="py-1 hover:text-foreground" onClick={onUncheck}>{t("project.uncheckAll", locale)}</button>
          )}
          <button type="button" className="py-1 hover:text-destructive" onClick={onClear}>{t("task.clear", locale)}</button>
        </div>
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
 * someone else), focus the next row, else the previous one, else the project's heading.
 * Spread the returned handlers on the element around the task projects.
 */
function useFocusFixup() {
  const focused = useRef<FocusedRow | null>(null);

  useLayoutEffect(() => {
    const f = focused.current;
    if (!f || f.row.isConnected) return;
    focused.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const rows = f.project.isConnected ? [...f.project.querySelectorAll<HTMLElement>(":scope > li[data-task-id]")] : [];
    (rows[f.index] ?? rows[f.index - 1] ?? document.querySelector<HTMLElement>("[data-list-heading]"))?.focus();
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
