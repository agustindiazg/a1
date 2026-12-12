import { useMemo, useRef, useState, type ReactNode } from "react";
import { Menu, MenuContent, MenuItemIcon, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "@ui-sdk/react/menu";
import { CalendarIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ListIcon, PlusIcon } from "lucide-react";
import { addDaysIso, formatDayHeading, parseIsoDate } from "@/lib/dates";
import { t, tf, useLocale } from "@/lib/i18n";
import { projectColorVar } from "@/lib/project-style";
import { actions, prefsOf, useStore } from "@/lib/store";
import { buildUpcomingPlan, calendarDays, shiftCalendarMonth, weekStart } from "@/lib/upcoming-calendar";
import { cn } from "@/lib/utils";
import type { Task } from "../../../shared/types.ts";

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

export function UpcomingCalendar({ today, selected, onSelect, renderTask, onMoveOverdue }: {
  today: string;
  selected: string;
  onSelect: (date: string) => void;
  renderTask: (task: Task) => ReactNode;
  onMoveOverdue: (tasks: Task[]) => void;
}) {
  const { tasks, projects, prefs, user } = useStore();
  const locale = useLocale();
  const localeTag = locale === "es" ? "es-AR" : "en-US";
  const [month, setMonth] = useState<string | null>(null);
  const [undatedOpen, setUndatedOpen] = useState(true);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const { byDay, overdue, undated, canAdd } = useMemo(() => {
    const active = new Set([...projects.keys()].filter((id) => !prefsOf(id).archived));
    return { ...buildUpcomingPlan(tasks.values(), active, today, user?.id), canAdd: active.size > 0 };
  }, [tasks, projects, prefs, today, user?.id]);

  const days = calendarDays(month ?? selected, month !== null);
  const label = formatDayHeading(selected, locale);
  const dayTasks = byDay.get(selected) ?? [];
  const showToday = selected !== today || (month !== null && month.slice(0, 7) !== today.slice(0, 7));
  const headingDay = month ?? weekStart(selected);
  const monthTitle = parseIsoDate(headingDay).toLocaleDateString(localeTag, {
    month: "long",
    ...(headingDay.slice(0, 4) !== today.slice(0, 4) && { year: "numeric" }),
  });

  function step(direction: -1 | 1) {
    if (month) setMonth(shiftCalendarMonth(month, direction));
    else onSelect(addDaysIso(direction * 7, parseIsoDate(selected)));
  }

  return (
    <div className="flex flex-col gap-4">
      <section
        aria-label={t("plan.calendar", locale)}
        className="ios-grouped-card px-2 pb-1.5 touch-pan-y"
        onTouchStart={(event) => {
          const finger = event.touches.length === 1 ? event.touches[0] : null;
          touchStart.current = finger ? { x: finger.clientX, y: finger.clientY } : null;
        }}
        onTouchCancel={() => { touchStart.current = null; }}
        onTouchEnd={(event) => {
          const start = touchStart.current;
          touchStart.current = null;
          const end = event.changedTouches[0];
          if (!start || !end || event.touches.length > 0) return;
          const dx = end.clientX - start.x;
          const dy = end.clientY - start.y;
          if (Math.abs(dx) >= 45 && Math.abs(dx) > 1.5 * Math.abs(dy)) step(dx < 0 ? 1 : -1);
        }}
      >
        <div className="flex min-h-11 items-center justify-between gap-1 pl-2">
          <span aria-live="polite" className="min-w-0 text-sm font-semibold first-letter:uppercase">
            {monthTitle}
          </span>
          <div className="flex shrink-0">
            {showToday && (
              <button type="button" className={actionClass} onClick={() => { onSelect(today); if (month) setMonth(today); }}>{t("nav.today", locale)}</button>
            )}
            <button type="button" className={cn(actionClass, "w-11")} aria-label={t(month ? "plan.prevMonth" : "plan.prevWeek", locale)} onClick={() => step(-1)}><ChevronLeftIcon aria-hidden="true" className="size-5" /></button>
            <button type="button" className={cn(actionClass, "w-11")} aria-label={t(month ? "plan.nextMonth" : "plan.nextWeek", locale)} onClick={() => step(1)}><ChevronRightIcon aria-hidden="true" className="size-5" /></button>
          </div>
        </div>
        <div aria-hidden="true" className="grid grid-cols-7 py-1 text-center text-[11px] font-semibold text-muted-foreground uppercase">
          {days.slice(0, 7).map((day) => <span key={day}>{parseIsoDate(day).toLocaleDateString(localeTag, { weekday: "narrow" })}</span>)}
        </div>
        <div role="group" aria-label={t("plan.pickDay", locale)} className="grid grid-cols-7">
          {days.map((day) => {
            const date = parseIsoDate(day);
            const items = byDay.get(day) ?? [];
            const colors = day < today && items.length ? ["var(--color-destructive)"] :
              [...new Set(items.map((task) => {
                const color = projects.get(task.projectId)?.color;
                return color ? projectColorVar(color) : "var(--app-tint)";
              }))].slice(0, 3);
            const dateLabel = date.toLocaleDateString(localeTag, { dateStyle: "full" });
            return (
              <button
                key={day}
                type="button"
                aria-label={items.length ? tf("plan.dayCount", { date: dateLabel, count: items.length }, locale) : dateLabel}
                aria-current={day === today ? "date" : undefined}
                aria-pressed={day === selected}
                onClick={() => { onSelect(day); if (month) setMonth(day); }}
                className="flex min-h-11 min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className={cn("grid size-8 place-items-center rounded-full text-sm", day === selected
                  ? "bg-[var(--app-tint)] font-semibold text-[var(--app-tint-foreground)]"
                  : day === today ? "font-bold text-[var(--app-tint)]"
                  : month && month.slice(0, 7) !== day.slice(0, 7) ? "text-muted-foreground" : "text-foreground")}>
                  {date.getDate()}
                </span>
                <span aria-hidden="true" className="flex h-1 gap-0.5">
                  {colors.map((color) => <span key={color} className="size-1 rounded-full" style={{ backgroundColor: color }} />)}
                </span>
              </button>
            );
          })}
        </div>
        <button type="button" className={cn(actionClass, "mx-auto flex")} aria-expanded={month !== null} onClick={() => setMonth(month ? null : selected)}>
          <ChevronDownIcon aria-hidden="true" className={cn("mr-1 size-4", month && "rotate-180")} />{t(month ? "plan.closeMonth" : "plan.showMonth", locale)}
        </button>
      </section>

      {selected === today && overdue.length > 0 && (
        <section aria-label={t("smart.overdue", locale)} className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2 px-1">
            <h2 className={cn(headingClass, "text-destructive")}>{t("smart.overdue", locale)} · {overdue.length}</h2>
            <button type="button" className={actionClass} onClick={() => onMoveOverdue(overdue)}>{t("smart.moveAllToday", locale)}</button>
          </div>
          <div className="task-list-group"><ul className="task-list-ul">{overdue.map(renderTask)}</ul></div>
        </section>
      )}

      <section aria-label={label} className="flex flex-col gap-2">
        <h2 className={cn(headingClass, "px-1")}>{label}{dayTasks.length > 0 && ` · ${dayTasks.length}`}</h2>
        <div className="task-list-group">
          <ul className="task-list-ul">{dayTasks.map(renderTask)}
            {!dayTasks.length && <li className="px-4 py-3 text-sm text-muted-foreground">{t("plan.emptyDay", locale)}</li>}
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

      {undated.length > 0 && (
        <section className="flex flex-col gap-1" aria-label={t("plan.undated", locale)}>
          <h2>
            <button type="button" aria-expanded={undatedOpen} onClick={() => setUndatedOpen(!undatedOpen)} className={cn(actionClass, headingClass, "min-h-10 justify-start gap-1 px-1")}>
              <ChevronDownIcon aria-hidden="true" className={cn("size-4", !undatedOpen && "-rotate-90")} />
              {t("plan.undated", locale)} · {undated.length}
            </button>
          </h2>
          {undatedOpen && <div className="task-list-group"><ul className="task-list-ul">{undated.map(renderTask)}</ul></div>}
        </section>
      )}
    </div>
  );
}
