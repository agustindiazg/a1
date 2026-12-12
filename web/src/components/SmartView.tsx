import { useMemo, useState, type FormEvent } from "react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Select, SelectContent, SelectItem, SelectItemIndicator, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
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
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EllipsisIcon,
  FileTextIcon,
  FlagIcon,
  FolderInputIcon,
  InboxIcon,
  LayersIcon,
  PanelLeftOpenIcon,
  PanelRightIcon,
  PencilIcon,
  PlusIcon,
  SunIcon,
  Trash2Icon,
  UserCheckIcon,
  XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirm } from "@/components/ui/confirm";
import { toast } from "@/components/ui/toaster";
import { CustomViewDialog } from "@/components/CustomViewDialog";
import { ProjectLinks } from "@/components/LinksView";
import { ProjectNotes } from "@/components/NoteList";
import { DueDateDialog } from "@/components/DueDateDialog";
import { ProjectGlyph } from "@/components/ProjectGlyph";
import { SortMenu } from "@/components/SortMenu";
import { ConnectionBadge } from "@/components/Sidebar";
import { AssigneeMenuItem } from "@/components/AssigneeMenuItem";
import { TaskItem } from "@/components/TaskItem";
import { UpcomingCalendar, UpcomingModeMenu } from "@/components/UpcomingCalendar";
import { addDaysIso, formatDayHeading, formatTodaySubtitle, localTimezone, todayIso } from "@/lib/dates";
import { t, tf, useLocale } from "@/lib/i18n";
import { projectColorVar } from "@/lib/project-style";
import { useCanSplitDetail, useIsMobile } from "@/lib/media";
import { ensurePushSubscription } from "@/lib/push";
import { toggleSidebarKeepingFocus, useSidebarCollapsed } from "@/lib/sidebar";
import { storageGet, storageSet } from "@/lib/storage";
import { actions, useStore } from "@/lib/store";
import { compareBySort } from "@/lib/task-sort";
import { cn } from "@/lib/utils";
import { parseQuickInput } from "../../../shared/quick-parse.ts";
import type { CustomView, ProjectSortMode, Task, TaskPriority } from "../../../shared/types.ts";

/**
 * Today, Upcoming, All and Assigned, plus custom views ("custom"): one person's page joining several
 * projects' tasks, notes and links as if they were one project (All, scoped to those projects).
 */
export function SmartView({
  mode,
  customView,
  onOpenProjects,
}: {
  mode: "today" | "upcoming" | "all" | "assigned" | "custom";
  customView?: CustomView;
  onOpenProjects: () => void;
}) {
  const { projects, tasks, user, flashing, settling, density, smartCapture, status, pendingOps, selectedTaskId, quickActions } = useStore();
  const locale = useLocale();
  const sidebarCollapsed = useSidebarCollapsed();
  const canSplit = useCanSplitDetail(sidebarCollapsed);
  const splitOpen = canSplit && selectedTaskId !== null && tasks.has(selectedTaskId);
  const compact = density === "compact";
  const [draft, setDraft] = useState("");
  const [targetProjectId, setTargetProjectId] = useState<number | null>(null);
  const [completedOpen, setCompletedOpen] = useState(false);
  const [editingTaskId, setEditingTaskId] = useState<number | null>(null);
  const [dueDateTaskId, setDueDateTaskId] = useState<number | null>(null);
  const [taskMenu] = useState(() => createMenuController<Task>());
  const isCustom = mode === "custom";
  /** All and custom views list every open task (optionally grouped by project). */
  const listsAll = mode === "all" || isCustom;
  const [editingView, setEditingView] = useState(false);

  // Today, All and Assigned get their own Manual / Priority / Time-or-Due order (default: due/time).
  const sortable = mode === "today" || listsAll || mode === "assigned";
  const sortKey = isCustom ? `viewSort:${customView?.id}` : `smartSort:${mode}`;
  // A custom view reads like a project: its own manual order by default (projects as listed in the view).
  const defaultSort: ProjectSortMode = isCustom ? "manual" : "due";
  const [sortMode, setSortMode] = useState<ProjectSortMode>(() => {
    const saved = storageGet(sortKey);
    return saved === "manual" || saved === "priority" || saved === "due" ? saved : defaultSort;
  });
  function changeSortMode(next: ProjectSortMode) {
    setSortMode(next);
    storageSet(sortKey, next === defaultSort ? "" : next);
  }

  // All: grouped by project with no per-task project label by default. A custom view: one mixed list
  // with each task's project shown. Both can be switched in the sort menu.
  const groupKey = isCustom ? `view:${customView?.id}:group` : "smartAll:group";
  const badgeKey = isCustom ? `view:${customView?.id}:showProject` : "smartAll:showProject";
  const [groupByProject, setGroupByProject] = useState(() => (isCustom ? storageGet(groupKey) === "1" : storageGet(groupKey) !== "0"));
  const [showProjectBadge, setShowProjectBadge] = useState(() => (isCustom ? storageGet(badgeKey) !== "0" : storageGet(badgeKey) === "1"));
  function toggleViewOption(value: string) {
    if (value === "group") {
      setGroupByProject((v) => {
        storageSet(groupKey, isCustom ? (v ? "" : "1") : v ? "0" : "");
        return !v;
      });
    } else if (value === "showProject") {
      setShowProjectBadge((v) => {
        storageSet(badgeKey, isCustom ? (v ? "0" : "") : v ? "" : "1");
        return !v;
      });
    }
  }

  // A custom view's projects, in its order (projects you left are already gone from it).
  const viewProjectIds = useMemo(
    () => (isCustom ? (customView?.projectIds ?? []).filter((id) => projects.has(id)) : null),
    [isCustom, customView, projects],
  );
  const allProjects = useMemo(
    () => (viewProjectIds ? viewProjectIds.map((id) => projects.get(id)!) : [...projects.values()]),
    [projects, viewProjectIds],
  );
  const defaultProject = useMemo(() => {
    if (targetProjectId !== null && projects.has(targetProjectId)) return projects.get(targetProjectId)!;
    if (isCustom) return allProjects[0] ?? null;
    return allProjects.find((l) => l.name.toLowerCase() === "my tasks") ?? allProjects[0] ?? null;
  }, [allProjects, projects, targetProjectId]);

  const today = todayIso();
  const isMobile = useIsMobile();
  const calendarKey = "upcomingCalendar";
  const [calendar, setCalendar] = useState(() => mode === "upcoming" && storageGet(calendarKey) === "1");
  const [calendarDay, setCalendarDay] = useState(today);
  const showCalendar = mode === "upcoming" && isMobile && calendar;

  function setUpcomingMode(value: boolean) {
    setCalendar(value);
    storageSet(calendarKey, value ? "1" : "");
  }
  const weekEnd = addDaysIso(7);
  const todaySubtitle = useMemo(() => formatTodaySubtitle(locale), [locale, today]);

  const { overdue, todayTasks, groupedDays, laterTasks, assignedTasks, allOpenTasks, allDoneTasks } = useMemo(() => {
    const scope = viewProjectIds ? new Set(viewProjectIds) : null;
    const inScope = [...tasks.values()].filter((task) => !scope || scope.has(task.projectId));
    const open = inScope.filter((task) => !task.done || settling.has(task.id));
    // "Manual" across projects: projects in sidebar order (a view's own order), then each project's manual order.
    const projectOrder = new Map((viewProjectIds ?? [...projects.keys()]).map((id, i) => [id, i]));
    const byProjectThenPos = (a: Task, b: Task) =>
      (projectOrder.get(a.projectId) ?? Infinity) - (projectOrder.get(b.projectId) ?? Infinity) ||
      b.position - a.position ||
      b.createdAt - a.createdAt;
    const bySelectedSort = compareBySort(sortMode, byProjectThenPos);
    const allOpen = open.toSorted(bySelectedSort);
    const allDone = inScope
      .filter((task) => task.done && !settling.has(task.id))
      .sort((a, b) => b.updatedAt - a.updatedAt || b.id - a.id);

    const dated = open
      .filter((task) => task.dueDate !== null)
      .sort((a, b) => {
        if (a.dueDate! !== b.dueDate!) return a.dueDate! < b.dueDate! ? -1 : 1;
        if (a.dueTime !== b.dueTime) {
          if (a.dueTime && !b.dueTime) return -1;
          if (!a.dueTime && b.dueTime) return 1;
          return a.dueTime! < b.dueTime! ? -1 : 1;
        }
        if (b.priority !== a.priority) return b.priority - a.priority;
        return b.position - a.position;
      });

    const overdueProject: Task[] = [];
    const todayProject: Task[] = [];
    const byDay = new Map<string, Task[]>();
    const later: Task[] = [];

    for (const task of dated) {
      const d = task.dueDate!;
      if (d < today) overdueProject.push(task);
      else if (d === today) {
        todayProject.push(task);
        byDay.set(d, [...(byDay.get(d) ?? []), task]);
      } else if (d <= weekEnd) {
        byDay.set(d, [...(byDay.get(d) ?? []), task]);
      } else {
        later.push(task);
      }
    }

    if (mode === "today" && sortMode !== "due") {
      overdueProject.sort(bySelectedSort);
      todayProject.sort(bySelectedSort);
    }

    const assigned = user
      ? open
          .filter((task) => task.assignedTo === user.id)
          .sort(bySelectedSort)
      : [];

    return {
      overdue: overdueProject,
      todayTasks: todayProject,
      groupedDays: [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : 1)),
      laterTasks: later,
      assignedTasks: assigned,
      allOpenTasks: allOpen,
      allDoneTasks: allDone,
    };
  }, [mode, tasks, settling, today, weekEnd, user, projects, sortMode, viewProjectIds]);

  async function addSmartTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft.trim() || !defaultProject) return;
    const raw = draft;
    const parsed = parseQuickInput(raw, {
      members: defaultProject.members,
      todayIso: today,
      locale,
      enableSmartTokens: smartCapture,
    });
    if (!parsed.title) return;
    const dueDate = parsed.dueDate ?? (mode === "today" ? today : null);
    const dueTime = dueDate ? parsed.dueTime : null;
    const reminderOffset = parsed.reminderOffsetMinutes ?? (dueTime ? 0 : null);
    const dueTz = dueDate && (dueTime || reminderOffset !== null) ? localTimezone() : null;
    const reminders = dueDate && reminderOffset !== null ? [{ offsetMinutes: reminderOffset }] : undefined;
    if (reminders) void ensurePushSubscription().catch(() => {});
    setDraft("");
    const ok = await actions.addTask(defaultProject.id, parsed.title, {
      dueDate,
      dueTime,
      dueTz,
      priority: parsed.priority ?? 0,
      recurrence: parsed.recurrence,
      reminders,
      assignedTo: parsed.assignee?.id ?? null,
    });
    if (!ok) setDraft((cur) => (cur === "" ? raw : cur));
  }

  function rescheduleOverdueToToday(items = overdue) {
    for (const task of items) void actions.updateTask(task.id, { dueDate: today });
    toast.info(
      items.length === 1
        ? t("smart.movedOverdueOne", locale)
        : tf("smart.movedOverdueMany", { n: items.length }, locale),
    );
  }

  function runTaskAction(task: Task | undefined, value: string) {
    if (!task) return;
    if (value === "details") return actions.selectTask(task.id);
    if (value === "edit") return setEditingTaskId(task.id);
    if (value === "notes") return void actions.openTaskNote(task.id);
    if (value === "delete") return void actions.deleteTask(task.id);
    if (value === "plan:selected") {
      if (!showCalendar || task.dueDate === calendarDay) return;
      const previous = task.dueDate;
      void actions.updateTask(task.id, { dueDate: calendarDay }).then((ok) => {
        if (ok) toast.success(tf("plan.scheduled", { date: formatDayHeading(calendarDay, locale) }, locale), {
          action: { label: t("common.undo", locale), onAction: () => void actions.updateTask(task.id, { dueDate: previous }) },
        });
      });
      return;
    }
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

  /** All view: one task card per project (sidebar order) when grouping, else one flat card. */
  const allTaskGroups = (items: Task[], label: string) => {
    if (!groupByProject) {
      return (
        <div className="task-list-group">
          <ul className="task-list-ul" aria-label={label}>
            {items.map(row)}
          </ul>
        </div>
      );
    }
    const byProject = new Map<number, Task[]>();
    for (const task of items) byProject.set(task.projectId, [...(byProject.get(task.projectId) ?? []), task]);
    const groups = allProjects.filter((l) => byProject.has(l.id));
    return (
      <div className="flex flex-col gap-5">
        {groups.map((l) => (
          <section key={l.id} aria-label={l.name} className="flex flex-col gap-2">
            <h2 className="px-1 md:px-0">
              <button
                type="button"
                onClick={() => actions.selectProject(l.id)}
                className="inline-flex max-w-full items-center gap-1.5 text-[13px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
              >
                <ProjectGlyph project={l} size="sm" />
                <span className="truncate">{l.name}</span>
                <span className="font-normal text-muted-foreground/70">{byProject.get(l.id)!.length}</span>
              </button>
            </h2>
            <div className="task-list-group">
              <ul className="task-list-ul">{byProject.get(l.id)!.map(row)}</ul>
            </div>
          </section>
        ))}
      </div>
    );
  };

  const row = (task: Task) => {
    const parent = projects.get(task.projectId);
    return (
      <TaskItem
        key={task.id}
        task={task}
        shared={(parent?.members.length ?? 0) > 1}
        compact={compact}
        selected={selectedTaskId === task.id}
        accentColor={parent?.color ? projectColorVar(parent.color) : undefined}
        onSelect={(opts) => actions.selectTask(task.id, opts)}
        flashing={flashing.has(task.id)}
        leaving={settling.get(task.id) === "leave"}
        menu={taskMenu}
        editing={editingTaskId === task.id}
        onStartEdit={() => setEditingTaskId(task.id)}
        onStopEdit={() => setEditingTaskId((cur) => (cur === task.id ? null : cur))}
        onOpenDueDate={() => setDueDateTaskId(task.id)}
        onAction={quickActions ? (value) => runTaskAction(task, value) : undefined}
        projectBadge={listsAll && !showProjectBadge ? undefined : parent}
      />
    );
  };

  const hasAnyToday = overdue.length > 0 || todayTasks.length > 0;
  const hasAnyUpcoming = overdue.length > 0 || groupedDays.length > 0 || laterTasks.length > 0;
  const dueDateTask = dueDateTaskId !== null ? (tasks.get(dueDateTaskId) ?? null) : null;

  const heading = isCustom
    ? (customView?.name ?? "")
    : mode === "today"
      ? t("nav.today", locale)
      : mode === "upcoming"
        ? t("nav.upcoming", locale)
        : mode === "all"
          ? t("nav.all", locale)
          : t("nav.assigned", locale);

  return (
    <div
      className={cn(
        "task-view mx-auto flex w-full flex-col gap-5 px-4 pt-0 pb-6 md:gap-6",
        splitOpen ? "max-w-none md:px-7 md:py-7" : "max-w-[960px] md:px-10 md:py-8",
      )}
    >
      {/* Mobile iOS 26 sticky top bar */}
      <div className="ios-mobile-topbar flex items-center justify-between gap-2 md:hidden">
        <div className="flex min-w-0 items-center gap-2">
          {mode !== "today" ? (
            <button
              type="button"
              onClick={onOpenProjects}
              className="ios-glass-pill liquid-glass"
            >
              <ChevronLeftIcon aria-hidden="true" className="size-5 stroke-[2.15]" />
              <span>{t(mode === "upcoming" ? "nav.home" : "nav.projects", locale)}</span>
            </button>
          ) : (
            (status !== "live" || pendingOps > 0) && (
              <ConnectionBadge status={status} pendingOps={pendingOps} className="ml-0" />
            )
          )}
        </div>
        <div className="flex items-center gap-2">
          {isMobile && mode === "upcoming" && <UpcomingModeMenu calendar={calendar} onChange={setUpcomingMode} />}
          {sortable && (
            <SortMenu
              value={sortMode}
              onChange={changeSortMode}
              defaultMode={defaultSort}
              dueLabel={mode === "today" ? t("time.label", locale) : undefined}
              iconOnly
              triggerClassName="ios-glass-circle-btn liquid-glass"
              options={
                listsAll
                  ? [
                      { value: "group", label: t("view.groupByProject", locale), checked: groupByProject },
                      { value: "showProject", label: t("view.showProject", locale), checked: showProjectBadge },
                    ]
                  : undefined
              }
              onToggleOption={toggleViewOption}
            />
          )}
          {isCustom && customView && (
            <ViewOptionsMenu view={customView} onEdit={() => setEditingView(true)} triggerClassName="ios-glass-circle-btn liquid-glass" />
          )}
        </div>
      </div>

      <header className="flex flex-col gap-1">
        {mode === "today" && (
          <span className="text-[12px] font-semibold tracking-wide text-muted-foreground uppercase md:hidden">
            {todaySubtitle}
          </span>
        )}

        {/* Title row */}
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
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <h1
              tabIndex={-1}
              data-list-heading
              className="truncate text-[32px] leading-[1.12] font-bold tracking-[-0.03em] outline-none md:text-[28px] md:font-semibold md:tracking-[-0.025em]"
            >
              {isCustom && customView?.icon && <span className="mr-2" aria-hidden="true">{customView.icon}</span>}
              {heading}
            </h1>
            {mode === "today" && (
              <span className="hidden text-[15px] font-medium text-muted-foreground md:inline">{todaySubtitle}</span>
            )}
          </div>
          {sortable && (
            <div className="hidden items-center gap-1 md:flex">
              <SortMenu
                value={sortMode}
                onChange={changeSortMode}
                defaultMode={defaultSort}
                dueLabel={mode === "today" ? t("time.label", locale) : undefined}
                options={
                  listsAll
                    ? [
                        { value: "group", label: t("view.groupByProject", locale), checked: groupByProject },
                        { value: "showProject", label: t("view.showProject", locale), checked: showProjectBadge },
                      ]
                    : undefined
                }
                onToggleOption={toggleViewOption}
              />
              {isCustom && customView && <ViewOptionsMenu view={customView} onEdit={() => setEditingView(true)} />}
            </div>
          )}
        </div>
        {/* The joined projects as overlapping icons (like a shared project's members); each opens its project. */}
        {isCustom && allProjects.length > 0 && (
          <div className="mt-1 flex items-center gap-2.5">
            <div className="flex items-center -space-x-1.5">
              {allProjects.slice(0, 6).map((l) => (
                <button
                  key={l.id}
                  type="button"
                  aria-label={l.name}
                  title={l.name}
                  onClick={() => actions.selectProject(l.id)}
                  className="relative inline-flex size-7 items-center justify-center rounded-full ring-2 ring-[var(--app-canvas)] transition-transform outline-none hover:z-10 hover:scale-105 focus-visible:z-10 focus-visible:ring-ring md:ring-[var(--app-surface)]"
                  style={l.icon ? { background: "var(--color-muted)" } : { background: l.color ? projectColorVar(l.color) : "var(--app-tint)", color: "#ffffff" }}
                >
                  {l.icon ? (
                    <span aria-hidden="true" className="text-[14px] leading-none">{l.icon}</span>
                  ) : (
                    <ProjectGlyph project={{ ...l, color: null }} size="sm" className="text-white" />
                  )}
                </button>
              ))}
            </div>
            <span className="text-[13px] text-muted-foreground">
              {allProjects.length === 1 ? t("views.projectsOne", locale) : tf("views.projectsCount", { n: allProjects.length }, locale)}
            </span>
          </div>
        )}
      </header>

      {/* Desktop-only inline composer (mobile uses the floating circular + button so capture is never duplicated) */}
      {(mode === "today" || listsAll) && defaultProject && (
        <form onSubmit={addSmartTask} className="hidden flex-col gap-2 md:flex">
          <div className="relative">
            <PlusIcon
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              name="title"
              value={draft}
              onChange={(e) => setDraft(e.currentTarget.value)}
              placeholder={tf(mode === "today" ? "smart.addTodayPlaceholder" : "smart.addAllPlaceholder", { project: defaultProject.name }, locale)}
              aria-label={t("task.new", locale)}
              maxLength={500}
              autoComplete="off"
              className={cn(
                "h-10 w-full rounded-lg border-border/80 bg-[var(--app-canvas)] pl-9 text-sm shadow-none transition-colors focus-visible:bg-background",
                draft.trim() && "pr-20",
              )}
            />
            {draft.trim() && (
              <Button type="submit" size="sm" className="absolute top-1/2 right-1.5 h-7 -translate-y-1/2 px-2.5 text-xs">
                {t("task.add", locale)}
              </Button>
            )}
          </div>
          {allProjects.length > 1 && (
            <Field className="flex flex-row items-center gap-2 text-xs text-muted-foreground">
              <FieldLabel className="text-xs font-normal text-muted-foreground">{t("smart.addTo", locale)}</FieldLabel>
              <Select
                items={allProjects.map((l) => ({ value: String(l.id), label: l.name }))}
                value={String(defaultProject.id)}
                onValueChange={(value) => value && setTargetProjectId(Number(value))}
              >
                <SelectTrigger className="inline-flex h-7 max-w-56 items-center justify-start gap-1.5 rounded-md border bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
                  <ProjectGlyph project={defaultProject} size="sm" />
                  <SelectValue className="min-w-0 flex-1 truncate text-left" />
                  <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                </SelectTrigger>
                <SelectContent collisionPadding={8}>
                  {allProjects.map((l) => (
                    <SelectItem key={l.id} value={String(l.id)} className="gap-2">
                      <ProjectGlyph project={l} size="sm" />
                      <span className="truncate">{l.name}</span>
                      <SelectItemIndicator className="ml-auto">
                        <CheckIcon aria-hidden="true" className="size-3.5" />
                      </SelectItemIndicator>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}
        </form>
      )}

      {isCustom && viewProjectIds && viewProjectIds.length > 0 && (
        <>
          <ProjectNotes projectIds={viewProjectIds} />
          <ProjectLinks projectIds={viewProjectIds} />
        </>
      )}

      {isCustom && viewProjectIds?.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
          <LayersIcon aria-hidden="true" className="mb-1 size-10 stroke-[1.5] text-muted-foreground/70" />
          <p className="text-[17px] font-semibold text-foreground">{t("views.noProjects", locale)}</p>
          <p className="max-w-xs text-[14px] text-muted-foreground">{t("views.noProjectsHint", locale)}</p>
          <Button variant="outline" size="sm" className="mt-2" onClick={() => setEditingView(true)}>
            <PencilIcon />
            {t("views.edit", locale)}
          </Button>
        </div>
      ) : listsAll ? (
        allOpenTasks.length > 0 || allDoneTasks.length > 0 ? (
          <div className="flex flex-col gap-6">
            {allOpenTasks.length > 0 ? (
              allTaskGroups(allOpenTasks, heading)
            ) : (
              <p className="py-6 text-center text-[15px] text-muted-foreground">{t("task.allDone", locale)}</p>
            )}
            {allDoneTasks.length > 0 && (
              <Collapsible open={completedOpen} onOpenChange={setCompletedOpen}>
                <div className="flex items-center justify-between gap-2 px-1 md:px-0">
                  <CollapsibleTrigger className="inline-flex items-center gap-1.5 py-1 text-[12px] font-semibold tracking-wide text-muted-foreground uppercase hover:text-foreground">
                    <ChevronRightIcon aria-hidden="true" className={cn("size-3.5 transition-transform", completedOpen && "rotate-90")} />
                    <span>
                      {t("task.completed", locale)} · {allDoneTasks.length}
                    </span>
                  </CollapsibleTrigger>
                </div>
                <CollapsiblePanel>
                  <div className="mt-2">{allTaskGroups(allDoneTasks, t("task.completed", locale))}</div>
                </CollapsiblePanel>
              </Collapsible>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
            <InboxIcon aria-hidden="true" className="mb-1 size-10 stroke-[1.5] text-muted-foreground/70" />
            <p className="text-[17px] font-semibold text-foreground">{t("smart.emptyAll", locale)}</p>
            <p className="max-w-xs text-[14px] text-muted-foreground">{t(isCustom ? "views.emptyHint" : "smart.emptyAllHint", locale)}</p>
          </div>
        )
      ) : mode === "assigned" ? (
        assignedTasks.length > 0 ? (
          <div className="task-list-group">
            <ul className="task-list-ul" aria-label={t("nav.assigned", locale)}>
              {assignedTasks.map(row)}
            </ul>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
            <UserCheckIcon aria-hidden="true" className="mb-1 size-10 stroke-[1.5] text-muted-foreground/70" />
            <p className="text-[17px] font-semibold text-foreground">{t("smart.emptyAssigned", locale)}</p>
            <p className="max-w-xs text-[14px] text-muted-foreground">{t("smart.emptyAssignedHint", locale)}</p>
          </div>
        )
      ) : mode === "today" ? (
        hasAnyToday ? (
          <div className="flex flex-col gap-6">
            {overdue.length > 0 && (
              <section aria-label={t("smart.overdue", locale)} className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2 px-1 md:px-0">
                  <h2 className="text-[12px] font-semibold tracking-wide text-destructive uppercase md:text-[12px]">
                    {t("smart.overdue", locale)} · {overdue.length}
                  </h2>
                  <button
                    type="button"
                    className="text-[13px] font-medium text-[var(--app-tint)] active:opacity-60 md:text-xs md:hover:underline"
                    onClick={() => rescheduleOverdueToToday()}
                  >
                    {t("smart.moveAllToday", locale)}
                  </button>
                </div>
                <div className="task-list-group">
                  <ul className="task-list-ul">{overdue.map(row)}</ul>
                </div>
              </section>
            )}
            {todayTasks.length > 0 && (
              <section aria-label={t("nav.today", locale)} className="flex flex-col gap-2">
                {overdue.length > 0 && (
                  <h2 className="px-1 text-[12px] font-semibold tracking-wide text-muted-foreground uppercase md:px-0">
                    {t("nav.today", locale)} · {todayTasks.length}
                  </h2>
                )}
                <div className="task-list-group">
                  <ul className="task-list-ul">{todayTasks.map(row)}</ul>
                </div>
              </section>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
            <SunIcon aria-hidden="true" className="mb-1 size-10 stroke-[1.5] text-muted-foreground/70" />
            <p className="text-[17px] font-semibold text-foreground">{t("smart.emptyToday", locale)}</p>
            <p className="max-w-xs text-[14px] text-muted-foreground">{t("smart.emptyTodayHint", locale)}</p>
          </div>
        )
      ) : showCalendar ? (
        <UpcomingCalendar today={today} selected={calendarDay} onSelect={setCalendarDay} renderTask={row} onMoveOverdue={rescheduleOverdueToToday} />
      ) : hasAnyUpcoming ? (
        <div className="flex flex-col gap-6">
          {overdue.length > 0 && (
            <section aria-label={t("smart.overdue", locale)} className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2 px-1 md:px-0">
                <h2 className="text-[12px] font-semibold tracking-wide text-destructive uppercase">
                  {t("smart.overdue", locale)} · {overdue.length}
                </h2>
                <button
                  type="button"
                  className="text-[13px] font-medium text-[var(--app-tint)] active:opacity-60 md:text-xs md:hover:underline"
                  onClick={() => rescheduleOverdueToToday()}
                >
                  {t("smart.moveAllToday", locale)}
                </button>
              </div>
              <div className="task-list-group">
                <ul className="task-list-ul">{overdue.map(row)}</ul>
              </div>
            </section>
          )}
          {groupedDays.map(([day, dayTasks]) => (
            <section key={day} aria-label={formatDayHeading(day, locale)} className="flex flex-col gap-2">
              <h2 className="px-1 text-[12px] font-semibold tracking-wide text-muted-foreground uppercase md:px-0">
                {formatDayHeading(day, locale)}
              </h2>
              <div className="task-list-group">
                <ul className="task-list-ul">{dayTasks.map(row)}</ul>
              </div>
            </section>
          ))}
          {laterTasks.length > 0 && (
            <section aria-label={t("smart.later", locale)} className="flex flex-col gap-2">
              <h2 className="px-1 text-[12px] font-semibold tracking-wide text-muted-foreground uppercase md:px-0">
                {t("smart.later", locale)} · {laterTasks.length}
              </h2>
              <div className="task-list-group">
                <ul className="task-list-ul">{laterTasks.map(row)}</ul>
              </div>
            </section>
          )}
        </div>
      ) : (
        <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
          <CalendarIcon aria-hidden="true" className="mb-1 size-10 stroke-[1.5] text-muted-foreground/70" />
          <p className="text-[17px] font-semibold text-foreground">{t("smart.emptyUpcoming", locale)}</p>
          <p className="max-w-xs text-[14px] text-muted-foreground">{t("smart.emptyUpcomingHint", locale)}</p>
        </div>
      )}

      <Menu
        controller={taskMenu}
        presentation={showCalendar ? "popover" : "auto"}
        onAction={(value) => runTaskAction(tasks.get(taskMenu.getPayload()?.id ?? -1), value)}
      >
        <MenuContent<Task> align="end" collisionPadding={8}>
          {(s) => {
            const live = s.payload && tasks.get(s.payload.id);
            if (!live) return null;
            const parent = projects.get(live.projectId);
            const isShared = (parent?.members.length ?? 0) > 1;
            const otherProjects = allProjects.filter((l) => l.id !== live.projectId);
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
                {showCalendar && live.dueDate !== calendarDay && (
                  <MenuItem value="plan:selected">
                    <MenuItemIcon><CalendarIcon /></MenuItemIcon>
                    {tf("plan.scheduleFor", { date: formatDayHeading(calendarDay, locale) }, locale)}
                  </MenuItem>
                )}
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
                {isShared && parent && (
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
                      {parent.members.map((m) => (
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
      {isCustom && customView && <CustomViewDialog open={editingView} onOpenChange={setEditingView} view={customView} />}
    </div>
  );
}

/** ⋯ on a custom view: edit it (name, emoji, projects) or delete it. */
function ViewOptionsMenu({ view, onEdit, triggerClassName }: { view: CustomView; onEdit: () => void; triggerClassName?: string }) {
  const locale = useLocale();
  async function run(value: string) {
    if (value === "edit") return onEdit();
    if (value === "delete") {
      const ok = await confirm({
        title: tf("views.deleteConfirm", { name: view.name }, locale),
        description: t("views.deleteDescription", locale),
        action: t("views.delete", locale),
        destructive: true,
      });
      if (!ok) return;
      try {
        await actions.deleteCustomView(view.id);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("common.saveError", locale));
      }
    }
  }
  return (
    <Menu presentation="auto" onAction={(value) => void run(value)}>
      <MenuTrigger
        aria-label={t("views.options", locale)}
        className={triggerClassName ?? "inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"}
      >
        <EllipsisIcon className="size-4" />
      </MenuTrigger>
      <MenuContent align="end" collisionPadding={8}>
        <MenuItem value="edit">
          <MenuItemIcon>
            <PencilIcon />
          </MenuItemIcon>
          {t("views.edit", locale)}
        </MenuItem>
        <MenuSeparator />
        <MenuItem value="delete" destructive>
          <MenuItemIcon>
            <Trash2Icon />
          </MenuItemIcon>
          {t("views.delete", locale)}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
