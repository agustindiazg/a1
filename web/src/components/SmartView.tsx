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
} from "@ui-sdk/react/menu";
import {
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FileTextIcon,
  FlagIcon,
  FolderInputIcon,
  PanelLeftOpenIcon,
  PanelRightIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  UserCheckIcon,
  XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { DueDateDialog } from "@/components/DueDateDialog";
import { ListGlyph } from "@/components/ListGlyph";
import { MobileTopActions } from "@/components/MobileTopActions";
import { ConnectionBadge } from "@/components/Sidebar";
import { AssigneeMenuItem } from "@/components/AssigneeMenuItem";
import { TaskItem } from "@/components/TaskItem";
import { addDaysIso, formatDayHeading, formatTodaySubtitle, localTimezone, todayIso } from "@/lib/dates";
import { t, tf, useLocale } from "@/lib/i18n";
import { listColorVar } from "@/lib/list-style";
import { useCanSplitDetail } from "@/lib/media";
import { ensurePushSubscription } from "@/lib/push";
import { toggleSidebarKeepingFocus, useSidebarCollapsed } from "@/lib/sidebar";
import { actions, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { parseQuickInput } from "../../../shared/quick-parse.ts";
import type { Task, TaskPriority } from "../../../shared/types.ts";

export function SmartView({ mode, onOpenLists }: { mode: "today" | "upcoming" | "all" | "assigned"; onOpenLists: () => void }) {
  const { lists, tasks, user, flashing, settling, density, smartCapture, status, pendingOps, selectedTaskId } = useStore();
  const locale = useLocale();
  const sidebarCollapsed = useSidebarCollapsed();
  const canSplit = useCanSplitDetail(sidebarCollapsed);
  const splitOpen = canSplit && selectedTaskId !== null && tasks.has(selectedTaskId);
  const compact = density === "compact";
  const [draft, setDraft] = useState("");
  const [targetListId, setTargetListId] = useState<number | null>(null);
  const [completedOpen, setCompletedOpen] = useState(false);
  const [editingTaskId, setEditingTaskId] = useState<number | null>(null);
  const [editingNotesId, setEditingNotesId] = useState<number | null>(null);
  const [dueDateTaskId, setDueDateTaskId] = useState<number | null>(null);
  const [taskMenu] = useState(() => createMenuController<Task>());

  const allLists = useMemo(() => [...lists.values()], [lists]);
  const defaultList = useMemo(() => {
    if (targetListId !== null && lists.has(targetListId)) return lists.get(targetListId)!;
    return allLists.find((l) => l.name.toLowerCase() === "my tasks") ?? allLists[0] ?? null;
  }, [allLists, lists, targetListId]);

  const today = todayIso();
  const weekEnd = addDaysIso(7);
  const todaySubtitle = useMemo(() => formatTodaySubtitle(locale), [locale, today]);

  const { overdue, todayTasks, groupedDays, laterTasks, assignedTasks, allOpenTasks, allDoneTasks } = useMemo(() => {
    const open = [...tasks.values()].filter((task) => !task.done || settling.has(task.id));
    const allOpen = open.toSorted((a, b) => b.createdAt - a.createdAt || b.id - a.id);
    const allDone = [...tasks.values()]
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

    const overdueList: Task[] = [];
    const todayList: Task[] = [];
    const byDay = new Map<string, Task[]>();
    const later: Task[] = [];

    for (const task of dated) {
      const d = task.dueDate!;
      if (d < today) overdueList.push(task);
      else if (d === today) {
        todayList.push(task);
        byDay.set(d, [...(byDay.get(d) ?? []), task]);
      } else if (d <= weekEnd) {
        byDay.set(d, [...(byDay.get(d) ?? []), task]);
      } else {
        later.push(task);
      }
    }

    const assigned = user
      ? open
          .filter((task) => task.assignedTo === user.id)
          .sort((a, b) => {
            if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
            if (a.dueDate && !b.dueDate) return -1;
            if (!a.dueDate && b.dueDate) return 1;
            return b.position - a.position;
          })
      : [];

    return {
      overdue: overdueList,
      todayTasks: todayList,
      groupedDays: [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : 1)),
      laterTasks: later,
      assignedTasks: assigned,
      allOpenTasks: allOpen,
      allDoneTasks: allDone,
    };
  }, [tasks, settling, today, weekEnd, user]);

  async function addSmartTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft.trim() || !defaultList) return;
    const raw = draft;
    const parsed = parseQuickInput(raw, {
      members: defaultList.members,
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
    const ok = await actions.addTask(defaultList.id, parsed.title, {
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

  function rescheduleOverdueToToday() {
    for (const task of overdue) void actions.updateTask(task.id, { dueDate: today });
    toast.info(
      overdue.length === 1
        ? t("smart.movedOverdueOne", locale)
        : tf("smart.movedOverdueMany", { n: overdue.length }, locale),
    );
  }

  function runTaskAction(task: Task | undefined, value: string) {
    if (!task) return;
    if (value === "details") return actions.selectTask(task.id);
    if (value === "edit") return setEditingTaskId(task.id);
    if (value === "notes") return actions.selectTask(task.id, { focus: "notes" });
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
      const target = lists.get(targetId);
      if (!target || targetId === task.listId) return;
      void actions.updateTask(task.id, { listId: targetId }).then((ok) => {
        if (ok) toast.info(`Moved to "${target.name}"`, { description: task.title });
      });
    }
  }

  const row = (task: Task) => {
    const parent = lists.get(task.listId);
    return (
      <TaskItem
        key={task.id}
        task={task}
        shared={(parent?.members.length ?? 0) > 1}
        compact={compact}
        selected={selectedTaskId === task.id}
        accentColor={parent?.color ? listColorVar(parent.color) : undefined}
        onSelect={(opts) => actions.selectTask(task.id, opts)}
        flashing={flashing.has(task.id)}
        leaving={settling.get(task.id) === "leave"}
        menu={taskMenu}
        editing={editingTaskId === task.id}
        onStartEdit={() => setEditingTaskId(task.id)}
        onStopEdit={() => setEditingTaskId((cur) => (cur === task.id ? null : cur))}
        editingNotes={editingNotesId === task.id}
        onStartEditNotes={() => setEditingNotesId(task.id)}
        onStopEditNotes={() => setEditingNotesId((cur) => (cur === task.id ? null : cur))}
        onOpenDueDate={() => setDueDateTaskId(task.id)}
        listBadge={parent}
      />
    );
  };

  const hasAnyToday = overdue.length > 0 || todayTasks.length > 0;
  const hasAnyUpcoming = overdue.length > 0 || groupedDays.length > 0 || laterTasks.length > 0;
  const dueDateTask = dueDateTaskId !== null ? (tasks.get(dueDateTaskId) ?? null) : null;

  const heading =
    mode === "today"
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
      {/* Mobile iOS 26 sticky top bar: same top actions as Lists Home (+ / Settings / Avatar) */}
      <div className="ios-mobile-topbar flex items-center justify-between gap-2 md:hidden">
        <div className="flex min-w-0 items-center gap-2">
          {mode !== "today" ? (
            <button
              type="button"
              onClick={onOpenLists}
              className="ios-glass-pill liquid-glass"
            >
              <ChevronLeftIcon aria-hidden="true" className="size-5 stroke-[2.15]" />
              <span>{t("nav.lists", locale)}</span>
            </button>
          ) : (
            (status !== "live" || pendingOps > 0) && (
              <ConnectionBadge status={status} pendingOps={pendingOps} className="ml-0" />
            )
          )}
        </div>
        <MobileTopActions />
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
              {heading}
            </h1>
            {mode === "today" && (
              <span className="hidden text-[15px] font-medium text-muted-foreground md:inline">{todaySubtitle}</span>
            )}
          </div>
        </div>
      </header>

      {/* Desktop-only inline composer (mobile uses the floating circular + button so capture is never duplicated) */}
      {(mode === "today" || mode === "all") && defaultList && (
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
              placeholder={tf(mode === "today" ? "smart.addTodayPlaceholder" : "smart.addAllPlaceholder", { list: defaultList.name }, locale)}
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
          {allLists.length > 1 && (
            <Field className="flex flex-row items-center gap-2 text-xs text-muted-foreground">
              <FieldLabel className="text-xs font-normal text-muted-foreground">{t("smart.addTo", locale)}</FieldLabel>
              <Select
                items={allLists.map((l) => ({ value: String(l.id), label: l.name }))}
                value={String(defaultList.id)}
                onValueChange={(value) => value && setTargetListId(Number(value))}
              >
                <SelectTrigger className="inline-flex h-7 max-w-56 items-center justify-start gap-1.5 rounded-md border bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
                  <ListGlyph list={defaultList} size="sm" />
                  <SelectValue className="min-w-0 flex-1 truncate text-left" />
                  <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                </SelectTrigger>
                <SelectContent collisionPadding={8}>
                  {allLists.map((l) => (
                    <SelectItem key={l.id} value={String(l.id)} className="gap-2">
                      <ListGlyph list={l} size="sm" />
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

      {mode === "all" ? (
        allOpenTasks.length > 0 || allDoneTasks.length > 0 ? (
          <div className="flex flex-col gap-6">
            {allOpenTasks.length > 0 ? (
              <div className="task-list-group">
                <ul className="task-list-ul" aria-label={t("nav.all", locale)}>
                  {allOpenTasks.map(row)}
                </ul>
              </div>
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
                  <div className="task-list-group mt-2">
                    <ul className="task-list-ul" aria-label={t("task.completed", locale)}>
                      {allDoneTasks.map(row)}
                    </ul>
                  </div>
                </CollapsiblePanel>
              </Collapsible>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-1 py-16 text-center">
            <p className="text-[15px] font-medium text-foreground">{t("smart.emptyAll", locale)}</p>
            <p className="max-w-xs text-[13px] text-muted-foreground">{t("smart.emptyAllHint", locale)}</p>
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
          <div className="flex flex-col items-center gap-1 py-16 text-center">
            <p className="text-[15px] font-medium text-foreground">{t("smart.emptyAssigned", locale)}</p>
            <p className="max-w-xs text-[13px] text-muted-foreground">{t("smart.emptyAssignedHint", locale)}</p>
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
                    onClick={rescheduleOverdueToToday}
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
          <div className="flex flex-col items-center gap-1 py-16 text-center">
            <p className="text-[16px] font-medium text-foreground">{t("smart.emptyToday", locale)}</p>
            <p className="text-[14px] text-muted-foreground">{t("smart.emptyTodayHint", locale)}</p>
          </div>
        )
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
                  onClick={rescheduleOverdueToToday}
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
        <div className="flex flex-col items-center gap-1 py-16 text-center">
          <p className="text-[15px] font-medium text-foreground">{t("smart.emptyUpcoming", locale)}</p>
          <p className="max-w-xs text-[13px] text-muted-foreground">{t("smart.emptyUpcomingHint", locale)}</p>
        </div>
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
            const parent = lists.get(live.listId);
            const isShared = (parent?.members.length ?? 0) > 1;
            const otherLists = allLists.filter((l) => l.id !== live.listId);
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
                  {live.notes ? t("task.editNote", locale) : t("task.addNote", locale)}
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
                    <MenuItem value="prio:3" className="text-[var(--list-red)]">
                      !!! {t("prio.high", locale)}
                      {live.priority === 3 && <CheckIcon aria-hidden="true" className="ml-auto size-3.5" />}
                    </MenuItem>
                    <MenuItem value="prio:2" className="text-[var(--list-orange)]">
                      !! {t("prio.medium", locale)}
                      {live.priority === 2 && <CheckIcon aria-hidden="true" className="ml-auto size-3.5" />}
                    </MenuItem>
                    <MenuItem value="prio:1" className="text-[var(--list-blue)]">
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
                {otherLists.length > 0 && (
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
                      {otherLists.map((target) => (
                        <MenuItem key={target.id} value={`move:${target.id}`}>
                          <MenuItemIcon>
                            <ListGlyph list={target} />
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
    </div>
  );
}
