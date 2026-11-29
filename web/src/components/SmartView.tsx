import { useMemo, useState, type FormEvent } from "react";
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
  CalendarDaysIcon,
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileTextIcon,
  FolderInputIcon,
  MenuIcon,
  PanelLeftOpenIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  UserCheckIcon,
  XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { toast } from "@/components/ui/toaster";
import { DueDateDialog } from "@/components/DueDateDialog";
import { ListGlyph } from "@/components/ListGlyph";
import { ConnectionBadge } from "@/components/Sidebar";
import { AssigneeMenuItem } from "@/components/AssigneeMenuItem";
import { TaskItem } from "@/components/TaskItem";
import { addDaysIso, formatDayHeading, todayIso } from "@/lib/dates";
import { t, useLocale } from "@/lib/i18n";
import { toggleSidebarKeepingFocus, useSidebarCollapsed } from "@/lib/sidebar";
import { actions, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { Task } from "../../../shared/types.ts";

export function SmartView({ mode, onOpenLists }: { mode: "today" | "upcoming" | "assigned"; onOpenLists: () => void }) {
  const { lists, tasks, user, flashing, settling, density, status, pendingOps } = useStore();
  const locale = useLocale();
  const sidebarCollapsed = useSidebarCollapsed();
  const compact = density === "compact";
  const [draft, setDraft] = useState("");
  const [targetListId, setTargetListId] = useState<number | null>(null);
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

  const { overdue, todayTasks, groupedDays, laterTasks, assignedTasks } = useMemo(() => {
    const open = [...tasks.values()].filter((t) => !t.done || settling.has(t.id));

    const dated = open
      .filter((t) => t.dueDate !== null)
      .sort((a, b) => (a.dueDate! < b.dueDate! ? -1 : a.dueDate! > b.dueDate! ? 1 : b.position - a.position));

    const overdueList: Task[] = [];
    const todayList: Task[] = [];
    const byDay = new Map<string, Task[]>();
    const later: Task[] = [];

    for (const t of dated) {
      const d = t.dueDate!;
      if (d < today) overdueList.push(t);
      else if (d === today) {
        todayList.push(t);
        byDay.set(d, [...(byDay.get(d) ?? []), t]);
      } else if (d <= weekEnd) {
        byDay.set(d, [...(byDay.get(d) ?? []), t]);
      } else {
        later.push(t);
      }
    }

    const assigned = user
      ? open
          .filter((t) => t.assignedTo === user.id)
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
    };
  }, [tasks, settling, today, weekEnd, user]);

  async function addTodayTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = draft.trim();
    if (!title || !defaultList) return;
    setDraft("");
    const ok = await actions.addTask(defaultList.id, title, { dueDate: today });
    if (!ok) setDraft((cur) => (cur === "" ? title : cur));
  }

  function rescheduleOverdueToToday() {
    for (const t of overdue) void actions.updateTask(t.id, { dueDate: today });
    toast.info(`Moved ${overdue.length} overdue ${overdue.length === 1 ? "task" : "tasks"} to Today`);
  }

  function runTaskAction(task: Task | undefined, value: string) {
    if (!task) return;
    if (value === "edit") return setEditingTaskId(task.id);
    if (value === "notes") return setEditingNotesId(task.id);
    if (value === "delete") return void actions.deleteTask(task.id);
    if (value === "due:today") return void actions.updateTask(task.id, { dueDate: todayIso() });
    if (value === "due:tomorrow") return void actions.updateTask(task.id, { dueDate: addDaysIso(1) });
    if (value === "due:next-week") return void actions.updateTask(task.id, { dueDate: addDaysIso(7) });
    if (value === "due:clear") return void actions.updateTask(task.id, { dueDate: null });
    if (value === "due:pick") return setDueDateTaskId(task.id);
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

  const row = (t: Task) => {
    const parent = lists.get(t.listId);
    return (
      <TaskItem
        key={t.id}
        task={t}
        shared={(parent?.members.length ?? 0) > 1}
        compact={compact}
        flashing={flashing.has(t.id)}
        leaving={settling.get(t.id) === "leave"}
        menu={taskMenu}
        editing={editingTaskId === t.id}
        onStartEdit={() => setEditingTaskId(t.id)}
        onStopEdit={() => setEditingTaskId((cur) => (cur === t.id ? null : cur))}
        editingNotes={editingNotesId === t.id}
        onStartEditNotes={() => setEditingNotesId(t.id)}
        onStopEditNotes={() => setEditingNotesId((cur) => (cur === t.id ? null : cur))}
        onOpenDueDate={() => setDueDateTaskId(t.id)}
        listBadge={parent}
      />
    );
  };

  const hasAnyToday = overdue.length > 0 || todayTasks.length > 0;
  const hasAnyUpcoming = overdue.length > 0 || groupedDays.length > 0 || laterTasks.length > 0;
  const dueDateTask = dueDateTaskId !== null ? (tasks.get(dueDateTaskId) ?? null) : null;

  const heading = mode === "today" ? "Today" : mode === "upcoming" ? "Upcoming" : "Assigned to me";

  return (
    <div className="task-view mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 py-6 sm:px-8 sm:py-10">
      <header className="flex items-center gap-2">
        <Button variant="ghost" size="icon" className="-ml-2 md:hidden" aria-label="Show lists" onClick={onOpenLists}>
          <MenuIcon />
        </Button>
        {sidebarCollapsed && (
          <Button
            variant="ghost"
            size="icon"
            data-sidebar-toggle="expand"
            aria-label="Show sidebar"
            title="Show sidebar (⌘B)"
            onClick={toggleSidebarKeepingFocus}
            className="-ml-2 hidden md:inline-flex"
          >
            <PanelLeftOpenIcon />
          </Button>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            {mode === "today" ? (
              <CalendarIcon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
            ) : mode === "upcoming" ? (
              <CalendarDaysIcon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
            ) : (
              <UserCheckIcon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
            )}
            <h1 tabIndex={-1} data-list-heading className="truncate text-2xl font-semibold tracking-tight outline-none">
              {heading}
            </h1>
          </div>
          {(status !== "live" || pendingOps > 0) && (
            <div className="flex md:hidden">
              <ConnectionBadge status={status} pendingOps={pendingOps} className="ml-0" />
            </div>
          )}
        </div>
      </header>

      {mode === "today" && defaultList && (
        <form onSubmit={addTodayTask} className="flex flex-col gap-2">
          <div className="relative">
            <PlusIcon
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              name="title"
              value={draft}
              onChange={(e) => setDraft(e.currentTarget.value)}
              placeholder={`Add a task for today in "${defaultList.name}"…`}
              aria-label="New task for today"
              maxLength={500}
              autoComplete="off"
              className={cn("h-11 w-full pl-9 text-base shadow-xs sm:text-sm", draft.trim() && "pr-16")}
            />
            {draft.trim() && (
              <Button type="submit" size="sm" className="absolute top-1/2 right-1.5 h-8 -translate-y-1/2 px-2.5 text-xs">
                Add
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

      {mode === "assigned" ? (
        assignedTasks.length > 0 ? (
          <Card className="gap-0 overflow-hidden py-0">
            <ul className="divide-y" aria-label="Tasks assigned to you">
              {assignedTasks.map(row)}
            </ul>
          </Card>
        ) : (
          <p className="py-12 text-center text-sm text-muted-foreground">
            Nothing assigned to you right now. Mention @username in a shared list to assign a task.
          </p>
        )
      ) : mode === "today" ? (
        hasAnyToday ? (
          <div className="flex flex-col gap-6">
            {overdue.length > 0 && (
              <section aria-label="Overdue tasks" className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-medium text-destructive">Overdue ({overdue.length})</h2>
                  <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={rescheduleOverdueToToday}>
                    Move all to Today
                  </Button>
                </div>
                <Card className="gap-0 overflow-hidden py-0">
                  <ul className="divide-y">{overdue.map(row)}</ul>
                </Card>
              </section>
            )}
            {todayTasks.length > 0 && (
              <section aria-label="Due today" className="flex flex-col gap-2">
                {overdue.length > 0 && <h2 className="text-sm font-medium text-muted-foreground">Today ({todayTasks.length})</h2>}
                <Card className="gap-0 overflow-hidden py-0">
                  <ul className="divide-y">{todayTasks.map(row)}</ul>
                </Card>
              </section>
            )}
          </div>
        ) : (
          <p className="py-12 text-center text-sm text-muted-foreground">All clear for today. 🎉</p>
        )
      ) : hasAnyUpcoming ? (
        <div className="flex flex-col gap-6">
          {overdue.length > 0 && (
            <section aria-label="Overdue tasks" className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-medium text-destructive">Overdue ({overdue.length})</h2>
                <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={rescheduleOverdueToToday}>
                  Move all to Today
                </Button>
              </div>
              <Card className="gap-0 overflow-hidden py-0">
                <ul className="divide-y">{overdue.map(row)}</ul>
              </Card>
            </section>
          )}
          {groupedDays.map(([day, dayTasks]) => (
            <section key={day} aria-label={formatDayHeading(day)} className="flex flex-col gap-2">
              <h2 className="text-sm font-medium text-muted-foreground">{formatDayHeading(day)}</h2>
              <Card className="gap-0 overflow-hidden py-0">
                <ul className="divide-y">{dayTasks.map(row)}</ul>
              </Card>
            </section>
          ))}
          {laterTasks.length > 0 && (
            <section aria-label="Later" className="flex flex-col gap-2">
              <h2 className="text-sm font-medium text-muted-foreground">Later ({laterTasks.length})</h2>
              <Card className="gap-0 overflow-hidden py-0">
                <ul className="divide-y">{laterTasks.map(row)}</ul>
              </Card>
            </section>
          )}
        </div>
      ) : (
        <p className="py-12 text-center text-sm text-muted-foreground">
          No upcoming dated tasks. Add a due date to any task to plan your week here.
        </p>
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
                <MenuItem value="edit">
                  <MenuItemIcon>
                    <PencilIcon />
                  </MenuItemIcon>
                  Edit
                </MenuItem>
                <MenuItem value="notes">
                  <MenuItemIcon>
                    <FileTextIcon />
                  </MenuItemIcon>
                  {live.notes ? "Edit note" : "Add note"}
                </MenuItem>
                <MenuSub>
                  <MenuSubTrigger className="after:hidden">
                    <MenuItemIcon>
                      <CalendarIcon />
                    </MenuItemIcon>
                    Due date
                    <MenuItemIcon mirror className="ml-auto text-muted-foreground">
                      <ChevronRightIcon />
                    </MenuItemIcon>
                  </MenuSubTrigger>
                  <MenuSubContent collisionPadding={8}>
                    <MenuItem value="due:today">Today</MenuItem>
                    <MenuItem value="due:tomorrow">Tomorrow</MenuItem>
                    <MenuItem value="due:next-week">Next week</MenuItem>
                    <MenuItem value="due:pick">Pick date…</MenuItem>
                    {live.dueDate && (
                      <>
                        <MenuSeparator />
                        <MenuItem value="due:clear">
                          <MenuItemIcon>
                            <XIcon />
                          </MenuItemIcon>
                          Clear date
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
                      Assign to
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
                            Unassign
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
                      Move to…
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
                  Delete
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
