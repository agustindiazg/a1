import { useEffect, useState, type FormEvent } from "react";
import { BellIcon, CalendarIcon, ClockIcon, RepeatIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { addDaysIso, localTimezone, todayIso } from "@/lib/dates";
import { t, useLocale } from "@/lib/i18n";
import { ensurePushSubscription } from "@/lib/push";
import { actions } from "@/lib/store";
import { cn } from "@/lib/utils";
import { formatRecurrenceSummary } from "../../../shared/recurrence.ts";
import type { RecurrenceFreq, RecurrenceMode, RecurrenceRule, ReminderInput, Task } from "../../../shared/types.ts";

type Props = {
  task: Task | null;
  onClose: () => void;
};

type RepeatPreset = "none" | "daily" | "weekdays" | "weekly" | "biweekly" | "monthly" | "yearly" | "custom";

const WEEKDAYS_MON_FIRST: { dow: number; en: string; es: string }[] = [
  { dow: 1, en: "M", es: "L" },
  { dow: 2, en: "T", es: "M" },
  { dow: 3, en: "W", es: "X" },
  { dow: 4, en: "T", es: "J" },
  { dow: 5, en: "F", es: "V" },
  { dow: 6, en: "S", es: "S" },
  { dow: 0, en: "S", es: "D" },
];

function detectPreset(rule: RecurrenceRule | null): RepeatPreset {
  if (!rule) return "none";
  if (rule.freq === "daily" && rule.interval === 1) return "daily";
  if (
    rule.freq === "weekly" &&
    rule.interval === 1 &&
    rule.byWeekday?.length === 5 &&
    [1, 2, 3, 4, 5].every((d) => rule.byWeekday!.includes(d))
  ) {
    return "weekdays";
  }
  if (rule.freq === "weekly" && rule.interval === 1 && !rule.byWeekday?.length) return "weekly";
  if (rule.freq === "weekly" && rule.interval === 2 && !rule.byWeekday?.length) return "biweekly";
  if (rule.freq === "monthly" && rule.interval === 1 && !rule.byMonthDay) return "monthly";
  if (rule.freq === "yearly" && rule.interval === 1) return "yearly";
  return "custom";
}

export function DueDateDialog({ task, onClose }: Props) {
  const locale = useLocale();
  const [date, setDate] = useState("");
  const [timeEnabled, setTimeEnabled] = useState(false);
  const [time, setTime] = useState("09:00");
  const [reminderOffset, setReminderOffset] = useState<number | null>(null);
  const [repeatPreset, setRepeatPreset] = useState<RepeatPreset>("none");
  const [repeatMode, setRepeatMode] = useState<RecurrenceMode>("schedule");
  const [customFreq, setCustomFreq] = useState<RecurrenceFreq>("weekly");
  const [customInterval, setCustomInterval] = useState(1);
  const [weekdays, setWeekdays] = useState<number[]>([]);

  useEffect(() => {
    if (!task) return;
    setDate(task.dueDate ?? "");
    setTimeEnabled(Boolean(task.dueTime));
    setTime(task.dueTime ?? "09:00");
    const firstRem = task.reminders.find((r) => r.sentAt === null) ?? task.reminders[0];
    setReminderOffset(firstRem ? (firstRem.offsetMinutes ?? 0) : null);
    const rule = task.recurrence;
    setRepeatPreset(detectPreset(rule));
    setRepeatMode(rule?.mode ?? "schedule");
    setCustomFreq(rule?.freq ?? "weekly");
    setCustomInterval(rule?.interval ?? 1);
    setWeekdays(rule?.byWeekday ?? []);
  }, [task]);

  const today = todayIso();
  const tomorrow = addDaysIso(1);
  const nextWeek = addDaysIso(7);

  function buildRecurrence(): RecurrenceRule | null {
    if (repeatPreset === "none") return null;
    if (repeatPreset === "daily") return { freq: "daily", interval: 1, mode: repeatMode };
    if (repeatPreset === "weekdays") return { freq: "weekly", interval: 1, mode: repeatMode, byWeekday: [1, 2, 3, 4, 5] };
    if (repeatPreset === "weekly") {
      return { freq: "weekly", interval: 1, mode: repeatMode, ...(weekdays.length > 0 ? { byWeekday: weekdays } : {}) };
    }
    if (repeatPreset === "biweekly") {
      return { freq: "weekly", interval: 2, mode: repeatMode, ...(weekdays.length > 0 ? { byWeekday: weekdays } : {}) };
    }
    if (repeatPreset === "monthly") return { freq: "monthly", interval: 1, mode: repeatMode };
    if (repeatPreset === "yearly") return { freq: "yearly", interval: 1, mode: repeatMode };
    return {
      freq: customFreq,
      interval: Math.max(1, Math.min(365, customInterval || 1)),
      mode: repeatMode,
      ...(customFreq === "weekly" && weekdays.length > 0 ? { byWeekday: weekdays } : {}),
    };
  }

  function applyQuickDay(nextDate: string | null) {
    setDate(nextDate ?? "");
    if (!nextDate) {
      setTimeEnabled(false);
      setReminderOffset(null);
    }
  }

  function toggleTime(next: boolean) {
    setTimeEnabled(next);
    if (next) {
      if (!date) setDate(today);
      if (reminderOffset === null) setReminderOffset(0);
    }
  }

  function selectReminder(offset: number | null) {
    setReminderOffset(offset);
    if (offset !== null && !date) setDate(today);
  }

  function selectRepeat(preset: RepeatPreset) {
    setRepeatPreset(preset);
    if (preset !== "none" && !date) setDate(today);
    if (preset === "weekly" || preset === "biweekly") setCustomFreq("weekly");
    if (preset !== "weekly" && preset !== "biweekly" && preset !== "custom") setWeekdays([]);
  }

  function toggleWeekday(dow: number) {
    setWeekdays((cur) => (cur.includes(dow) ? cur.filter((d) => d !== dow) : [...cur, dow].sort((a, b) => a - b)));
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!task) return;
    const effectiveDate = date || null;
    const effectiveTime = effectiveDate && timeEnabled ? time : null;
    const effectiveTz = effectiveDate && (effectiveTime || reminderOffset !== null) ? localTimezone() : null;
    const recurrence = buildRecurrence();
    const reminders: ReminderInput[] = effectiveDate && reminderOffset !== null ? [{ offsetMinutes: reminderOffset }] : [];

    if (reminders.length > 0) {
      // Request push subscription contextually the first time a user schedules a reminder (never blocks save).
      void ensurePushSubscription().catch(() => {});
    }

    void actions.updateTask(task.id, {
      dueDate: effectiveDate,
      dueTime: effectiveTime,
      dueTz: effectiveTz,
      recurrence,
      reminders,
    });
    onClose();
  }

  const previewRule = buildRecurrence();
  const showWeekdays = repeatPreset === "weekly" || repeatPreset === "biweekly" || (repeatPreset === "custom" && customFreq === "weekly");

  return (
    <ResponsiveSheet
      open={task !== null}
      onOpenChange={(next) => !next && onClose()}
      title={t("task.dueDate", locale)}
      description={task?.title}
      closeLabel={t("common.cancel", locale)}
      dialogClassName="max-w-md"
      footer={null}
    >
      <form key={task?.id ?? "none"} onSubmit={onSubmit} className="flex flex-col gap-4">
        {/* Quick day presets + calendar input */}
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-wrap gap-1.5">
            <Button
              type="button"
              size="sm"
              variant={date === today ? "default" : "outline"}
              onClick={() => applyQuickDay(today)}
            >
              <CalendarIcon className="size-3.5" />
              {t("task.dueToday", locale)}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={date === tomorrow ? "default" : "outline"}
              onClick={() => applyQuickDay(tomorrow)}
            >
              {t("task.dueTomorrow", locale)}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={date === nextWeek ? "default" : "outline"}
              onClick={() => applyQuickDay(nextWeek)}
            >
              {t("task.dueNextWeek", locale)}
            </Button>
            {date && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="text-muted-foreground"
                onClick={() => applyQuickDay(null)}
              >
                <XIcon className="size-3.5" />
                {t("task.dueClear", locale)}
              </Button>
            )}
          </div>

          <input
            type="date"
            aria-label={t("task.duePick", locale)}
            value={date}
            onChange={(e) => applyQuickDay(e.currentTarget.value || null)}
            className="h-10 rounded-xl border bg-[var(--app-surface)] px-3 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-9 md:rounded-md md:bg-background md:text-sm"
          />
        </div>

        {/* Time */}
        <div className="flex items-center justify-between gap-3 border-t border-border/70 pt-3">
          <label className="inline-flex items-center gap-2 text-sm font-medium text-foreground">
            <ClockIcon aria-hidden="true" className="size-4 text-muted-foreground" />
            <span>{t("time.label", locale)}</span>
          </label>
          <div className="flex items-center gap-2">
            {timeEnabled && (
              <input
                type="time"
                aria-label={t("time.label", locale)}
                value={time}
                onChange={(e) => setTime(e.currentTarget.value || "09:00")}
                className="h-8 rounded-md border bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            )}
            <button
              type="button"
              role="switch"
              aria-checked={timeEnabled}
              aria-label={t("time.label", locale)}
              onClick={() => toggleTime(!timeEnabled)}
              className={cn(
                "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                timeEnabled ? "bg-[var(--app-tint)]" : "bg-muted-foreground/30",
              )}
            >
              <span
                className={cn(
                  "inline-block size-4 rounded-full bg-white shadow transition-transform",
                  timeEnabled ? "translate-x-4.5" : "translate-x-0.5",
                )}
              />
            </button>
          </div>
        </div>

        {/* Personal Reminder */}
        <div className="flex flex-col gap-2 border-t border-border/70 pt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-sm font-medium text-foreground">
              <BellIcon aria-hidden="true" className="size-4 text-muted-foreground" />
              <span>{t("reminder.label", locale)}</span>
            </span>
            <span className="text-[11.5px] text-muted-foreground">{t("reminder.personalHint", locale)}</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { value: null, label: t("reminder.none", locale) },
                { value: 0, label: t("reminder.atTime", locale) },
                { value: 15, label: t("reminder.15m", locale) },
                { value: 60, label: t("reminder.1h", locale) },
                { value: 1440, label: t("reminder.1d", locale) },
              ] as const
            ).map((opt) => (
              <button
                key={String(opt.value)}
                type="button"
                aria-pressed={reminderOffset === opt.value}
                onClick={() => selectReminder(opt.value)}
                className={cn(
                  "rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
                  reminderOffset === opt.value
                    ? "border-[var(--app-tint)] bg-[var(--app-tint)] text-white"
                    : "border-border bg-muted/45 text-foreground hover:bg-muted",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Recurrence */}
        <div className="flex flex-col gap-2.5 border-t border-border/70 pt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-sm font-medium text-foreground">
              <RepeatIcon aria-hidden="true" className="size-4 text-muted-foreground" />
              <span>{t("repeat.label", locale)}</span>
            </span>
            {repeatPreset !== "none" && (
              <div className="inline-flex rounded-lg border bg-muted/50 p-0.5 text-[11px]" role="group">
                <button
                  type="button"
                  aria-pressed={repeatMode === "schedule"}
                  onClick={() => setRepeatMode("schedule")}
                  className={cn(
                    "rounded-md px-2 py-0.5 font-medium transition-colors",
                    repeatMode === "schedule" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground",
                  )}
                >
                  {t("repeat.modeSchedule", locale)}
                </button>
                <button
                  type="button"
                  aria-pressed={repeatMode === "completion"}
                  onClick={() => setRepeatMode("completion")}
                  className={cn(
                    "rounded-md px-2 py-0.5 font-medium transition-colors",
                    repeatMode === "completion" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground",
                  )}
                >
                  {t("repeat.modeCompletion", locale)}
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ["none", t("repeat.none", locale)],
                ["daily", t("repeat.daily", locale)],
                ["weekdays", t("repeat.weekdays", locale)],
                ["weekly", t("repeat.weekly", locale)],
                ["biweekly", t("repeat.biweekly", locale)],
                ["monthly", t("repeat.monthly", locale)],
                ["yearly", t("repeat.yearly", locale)],
                ["custom", t("repeat.custom", locale)],
              ] as [RepeatPreset, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={repeatPreset === key}
                onClick={() => selectRepeat(key)}
                className={cn(
                  "rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
                  repeatPreset === key
                    ? "border-[var(--app-tint)] bg-[var(--app-tint)] text-white"
                    : "border-border bg-muted/45 text-foreground hover:bg-muted",
                )}
              >
                {label}
              </button>
            ))}
          </div>

          {repeatPreset === "custom" && (
            <div className="flex items-center gap-2 text-xs">
              <span className="text-muted-foreground">{t("repeat.every", locale)}</span>
              <input
                type="number"
                min={1}
                max={365}
                value={customInterval}
                onChange={(e) => setCustomInterval(Math.max(1, Number(e.currentTarget.value) || 1))}
                className="h-8 w-16 rounded-md border bg-background px-2 text-center text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <select
                value={customFreq}
                onChange={(e) => setCustomFreq(e.currentTarget.value as RecurrenceFreq)}
                className="h-8 rounded-md border bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="daily">{t("repeat.unitDays", locale)}</option>
                <option value="weekly">{t("repeat.unitWeeks", locale)}</option>
                <option value="monthly">{t("repeat.unitMonths", locale)}</option>
                <option value="yearly">{t("repeat.unitYears", locale)}</option>
              </select>
            </div>
          )}

          {showWeekdays && (
            <div className="flex items-center gap-1.5">
              {WEEKDAYS_MON_FIRST.map((w) => {
                const active = weekdays.includes(w.dow);
                return (
                  <button
                    key={w.dow}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleWeekday(w.dow)}
                    className={cn(
                      "inline-flex size-7 items-center justify-center rounded-full border text-xs font-semibold transition-colors",
                      active
                        ? "border-[var(--app-tint)] bg-[var(--app-tint)] text-white"
                        : "border-border bg-muted/45 text-foreground hover:bg-muted",
                    )}
                  >
                    {locale === "es" ? w.es : w.en}
                  </button>
                );
              })}
            </div>
          )}

          {previewRule && (
            <p className="text-xs text-muted-foreground">{formatRecurrenceSummary(previewRule, locale)}</p>
          )}
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-border/70 pt-3 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" className="hidden sm:inline-flex" onClick={onClose}>
            {t("common.cancel", locale)}
          </Button>
          <Button type="submit" className="h-11 rounded-xl md:h-9 md:rounded-md">
            {t("common.save", locale)}
          </Button>
        </div>
      </form>
    </ResponsiveSheet>
  );
}
