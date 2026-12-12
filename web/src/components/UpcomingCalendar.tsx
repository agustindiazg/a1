import { useMemo, useRef, useState, type ReactNode, type TouchEvent } from "react";
import { Menu, MenuContent, MenuItemIcon, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "@ui-sdk/react/menu";
import { CalendarIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ListIcon, PlusIcon } from "lucide-react";
import { addDaysIso, formatDayHeading, parseIsoDate } from "@/lib/dates";
import { t, tf, useLocale } from "@/lib/i18n";
import { projectColorVar } from "@/lib/project-style";
import { actions, useStore } from "@/lib/store";
import { buildUpcomingPlan, calendarDays, shiftCalendarMonth, weekStart } from "@/lib/upcoming-calendar";
import { cn } from "@/lib/utils";
import type { Project, Task } from "../../../shared/types.ts";

export function UpcomingModeMenu({ calendar, onChange }: { calendar: boolean; onChange: (value: boolean) => void }) {
  const locale = useLocale();
  return (
    <Menu presentation="popover">
      <MenuTrigger aria-label={t("plan.viewAs", locale)} className="ios-glass-circle-btn liquid-glass">
        {calendar ? <CalendarIcon aria-hidden="true" /> : <ListIcon aria-hidden="true" />}
      </MenuTrigger>
      <MenuContent align="end" collisionPadding={8}>
        <MenuRadioGroup name="upcoming-mode" value={calendar ? "calendar" : "list"} onValueChange={(value) => onChange(value === "calendar")}>
          <MenuRadioItem value="list" closeOnSelect>
            <MenuItemIcon><ListIcon /></MenuItemIcon>{t("plan.list", locale)}<MenuItemIndicator />
          </MenuRadioItem>
          <MenuRadioItem value="calendar" closeOnSelect>
            <MenuItemIcon><CalendarIcon /></MenuItemIcon>{t("plan.calendar", locale)}<MenuItemIndicator />
          </MenuRadioItem>
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}

const headingClass = "text-xs font-semibold tracking-wide text-muted-foreground uppercase";
const actionClass = "inline-flex min-h-11 items-center justify-center rounded-lg px-2.5 text-sm font-medium text-[var(--app-tint)] active:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring";

type CalendarSelection = {
  today: string;
  selected: string;
  onSelect: (date: string) => void;
};
type CalendarData = {
  byDay: ReadonlyMap<string, Task[]>;
  projects: ReadonlyMap<number, Project>;
};
type RenderTask = (task: Task) => ReactNode;

export function UpcomingCalendar({ today, selected, onSelect, renderTask, onMoveOverdue }: CalendarSelection & {
  renderTask: RenderTask;
  onMoveOverdue: (tasks: Task[]) => void;
}) {
  const { tasks, projects, prefs, user } = useStore();
  const plan = useMemo(() => {
    const active = new Set([...projects.keys()].filter((id) => !prefs.get(id)?.archived));
    return { ...buildUpcomingPlan(tasks.values(), active, today, user?.id), canAdd: active.size > 0 };
  }, [tasks, projects, prefs, today, user?.id]);

  return (
    <div className="flex flex-col gap-4">
      <CalendarNavigator today={today} selected={selected} onSelect={onSelect} byDay={plan.byDay} projects={projects} />
      {selected === today && plan.overdue.length > 0 && (
        <OverdueSection tasks={plan.overdue} renderTask={renderTask} onMove={() => onMoveOverdue(plan.overdue)} />
      )}
      <SelectedDay selected={selected} tasks={plan.byDay.get(selected) ?? []} canAdd={plan.canAdd} renderTask={renderTask} />
      {plan.undated.length > 0 && <UndatedSection tasks={plan.undated} renderTask={renderTask} />}
    </div>
  );
}

function useCalendarSwipe(step: (direction: -1 | 1) => void) {
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  return {
    onTouchStart(event: TouchEvent<HTMLElement>) {
      const finger = event.touches.length === 1 ? event.touches[0] : null;
      touchStart.current = finger ? { x: finger.clientX, y: finger.clientY } : null;
    },
    onTouchCancel() { touchStart.current = null; },
    onTouchEnd(event: TouchEvent<HTMLElement>) {
      const start = touchStart.current;
      touchStart.current = null;
      const end = event.changedTouches[0];
      if (!start || !end || event.touches.length > 0) return;
      const dx = end.clientX - start.x;
      const dy = end.clientY - start.y;
      if (Math.abs(dx) >= 45 && Math.abs(dx) > 1.5 * Math.abs(dy)) step(dx < 0 ? 1 : -1);
    },
  };
}

function CalendarNavigator({ today, selected, onSelect, byDay, projects }: CalendarSelection & CalendarData) {
  const locale = useLocale();
  const [month, setMonth] = useState<string | null>(null);
  const monthly = month !== null;
  const days = calendarDays(month ?? selected, monthly);
  const showToday = selected !== today || (month !== null && month.slice(0, 7) !== today.slice(0, 7));
  const headingDay = month ?? weekStart(selected);
  const monthTitle = parseIsoDate(headingDay).toLocaleDateString(locale === "es" ? "es-AR" : "en-US", {
    month: "long",
    ...(headingDay.slice(0, 4) !== today.slice(0, 4) && { year: "numeric" }),
  });

  function step(direction: -1 | 1) {
    if (month) setMonth(shiftCalendarMonth(month, direction));
    else onSelect(addDaysIso(direction * 7, parseIsoDate(selected)));
  }

  function select(day: string) {
    onSelect(day);
    if (monthly) setMonth(day);
  }

  const swipe = useCalendarSwipe(step);
  return (
    <section aria-label={t("plan.calendar", locale)} className="ios-grouped-card px-2 pb-1.5 touch-pan-y" {...swipe}>
      <div className="flex min-h-11 items-center justify-between gap-1 pl-2">
        <span aria-live="polite" className="min-w-0 text-sm font-semibold first-letter:uppercase">{monthTitle}</span>
        <div className="flex shrink-0">
          {showToday && <button type="button" className={actionClass} onClick={() => select(today)}>{t("nav.today", locale)}</button>}
          <CalendarArrow direction={-1} monthly={monthly} step={step} />
          <CalendarArrow direction={1} monthly={monthly} step={step} />
        </div>
      </div>
      <CalendarDays today={today} selected={selected} onSelect={select} days={days} month={month} byDay={byDay} projects={projects} />
      <button type="button" className={cn(actionClass, "mx-auto flex")} aria-expanded={monthly} onClick={() => setMonth(monthly ? null : selected)}>
        <ChevronDownIcon aria-hidden="true" className={cn("mr-1 size-4", monthly && "rotate-180")} />{t(monthly ? "plan.closeMonth" : "plan.showMonth", locale)}
      </button>
    </section>
  );
}

function CalendarArrow({ direction, monthly, step }: { direction: -1 | 1; monthly: boolean; step: (direction: -1 | 1) => void }) {
  const locale = useLocale();
  const previous = direction === -1;
  const label = previous ? (monthly ? "plan.prevMonth" : "plan.prevWeek") : (monthly ? "plan.nextMonth" : "plan.nextWeek");
  const Icon = previous ? ChevronLeftIcon : ChevronRightIcon;
  return <button type="button" className={cn(actionClass, "w-11")} aria-label={t(label, locale)} onClick={() => step(direction)}><Icon aria-hidden="true" className="size-5" /></button>;
}

function CalendarDays({ today, selected, onSelect, days, month, byDay, projects }: CalendarSelection & CalendarData & { days: string[]; month: string | null }) {
  const locale = useLocale();
  const tag = locale === "es" ? "es-AR" : "en-US";
  return (
    <>
      <div aria-hidden="true" className="grid grid-cols-7 py-1 text-center text-[11px] font-semibold text-muted-foreground uppercase">
        {days.slice(0, 7).map((day) => <span key={day}>{parseIsoDate(day).toLocaleDateString(tag, { weekday: "narrow" })}</span>)}
      </div>
      <div role="group" aria-label={t("plan.pickDay", locale)} className="grid grid-cols-7">
        {days.map((day) => (
          <CalendarDayButton key={day} day={day} today={today} selected={day === selected}
            outside={month !== null && month.slice(0, 7) !== day.slice(0, 7)}
            items={byDay.get(day) ?? []} projects={projects} onClick={() => onSelect(day)} />
        ))}
      </div>
    </>
  );
}

function CalendarDayButton({ day, today, selected, outside, items, projects, onClick }: {
  day: string; today: string; selected: boolean; outside: boolean;
  items: Task[]; projects: ReadonlyMap<number, Project>; onClick: () => void;
}) {
  const locale = useLocale();
  const date = parseIsoDate(day);
  const dateLabel = date.toLocaleDateString(locale === "es" ? "es-AR" : "en-US", { dateStyle: "full" });
  const colors = calendarDotColors({ day, today, items, projects });
  const isToday = day === today;
  return (
    <button type="button" aria-label={items.length ? tf("plan.dayCount", { date: dateLabel, count: items.length }, locale) : dateLabel}
      aria-current={isToday ? "date" : undefined} aria-pressed={selected} onClick={onClick}
      className="flex min-h-11 min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <span className={cn("grid size-8 place-items-center rounded-full text-sm", selected
        ? "bg-[var(--app-tint)] font-semibold text-[var(--app-tint-foreground)]"
        : isToday ? "font-bold text-[var(--app-tint)]" : outside ? "text-muted-foreground" : "text-foreground")}>
        {date.getDate()}
      </span>
      <span aria-hidden="true" className="flex h-1 gap-0.5">
        {colors.map((color) => <span key={color} className="size-1 rounded-full" style={{ backgroundColor: color }} />)}
      </span>
    </button>
  );
}

function calendarDotColors({ day, today, items, projects }: { day: string; today: string; items: Task[]; projects: ReadonlyMap<number, Project> }): string[] {
  if (day < today && items.length) return ["var(--color-destructive)"];
  return [...new Set(items.map((task) => {
    const color = projects.get(task.projectId)?.color;
    return color ? projectColorVar(color) : "var(--app-tint)";
  }))].slice(0, 3);
}

function OverdueSection({ tasks, renderTask, onMove }: { tasks: Task[]; renderTask: RenderTask; onMove: () => void }) {
  const locale = useLocale();
  return (
    <section aria-label={t("smart.overdue", locale)} className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 px-1">
        <h2 className={cn(headingClass, "text-destructive")}>{t("smart.overdue", locale)} · {tasks.length}</h2>
        <button type="button" className={actionClass} onClick={onMove}>{t("smart.moveAllToday", locale)}</button>
      </div>
      <div className="task-list-group"><ul className="task-list-ul">{tasks.map(renderTask)}</ul></div>
    </section>
  );
}

function SelectedDay({ selected, tasks, canAdd, renderTask }: { selected: string; tasks: Task[]; canAdd: boolean; renderTask: RenderTask }) {
  const locale = useLocale();
  const label = formatDayHeading(selected, locale);
  return (
    <section aria-label={label} className="flex flex-col gap-2">
      <h2 className={cn(headingClass, "px-1")}>{label}{tasks.length > 0 && ` · ${tasks.length}`}</h2>
      <div className="task-list-group">
        <ul className="task-list-ul">{tasks.map(renderTask)}
          {!tasks.length && <li className="px-4 py-3 text-sm text-muted-foreground">{t("plan.emptyDay", locale)}</li>}
          {canAdd && (
            <li>
              <button type="button" className={cn(actionClass, "w-full justify-start gap-2 px-4")} onClick={() => actions.setCaptureOpen(true, selected)}>
                <PlusIcon aria-hidden="true" className="size-5" />{t("task.new", locale)}
              </button>
            </li>
          )}
        </ul>
      </div>
    </section>
  );
}

function UndatedSection({ tasks, renderTask }: { tasks: Task[]; renderTask: RenderTask }) {
  const locale = useLocale();
  const [open, setOpen] = useState(true);
  return (
    <section className="flex flex-col gap-1" aria-label={t("plan.undated", locale)}>
      <h2>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cn(actionClass, headingClass, "min-h-10 justify-start gap-1 px-1")}>
          <ChevronDownIcon aria-hidden="true" className={cn("size-4", !open && "-rotate-90")} />
          {t("plan.undated", locale)} · {tasks.length}
        </button>
      </h2>
      {open && <div className="task-list-group"><ul className="task-list-ul">{tasks.map(renderTask)}</ul></div>}
    </section>
  );
}
