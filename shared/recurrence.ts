// Pure recurrence & timezone reminder math shared by server and web client (zero dependencies).

import {
  RECURRENCE_FREQS,
  RECURRENCE_MODES,
  type RecurrenceFreq,
  type RecurrenceMode,
  type RecurrenceRule,
} from "./types.ts";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function parseUtcDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d));
}

function formatUtcDate(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function daysInUtcMonth(year: number, monthIndex0: number): number {
  return new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
}

export function addUtcDays(iso: string, days: number): string {
  const d = parseUtcDate(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return formatUtcDate(d);
}

function addUtcMonths(iso: string, months: number, targetDay?: number): string {
  const d = parseUtcDate(iso);
  const totalMonths = d.getUTCFullYear() * 12 + d.getUTCMonth() + months;
  const year = Math.floor(totalMonths / 12);
  const month0 = ((totalMonths % 12) + 12) % 12;
  const maxDay = daysInUtcMonth(year, month0);
  const desired = targetDay === -1 ? maxDay : targetDay ?? d.getUTCDate();
  const clamped = Math.max(1, Math.min(maxDay, desired));
  return formatUtcDate(new Date(Date.UTC(year, month0, clamped)));
}

function addUtcYears(iso: string, years: number): string {
  const d = parseUtcDate(iso);
  const year = d.getUTCFullYear() + years;
  const month0 = d.getUTCMonth();
  const maxDay = daysInUtcMonth(year, month0);
  const clamped = Math.min(maxDay, d.getUTCDate());
  return formatUtcDate(new Date(Date.UTC(year, month0, clamped)));
}

export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
}

export function isValidDueTime(value: string): boolean {
  return TIME_RE.test(value);
}

export function isValidIanaTimezone(tz: string): boolean {
  if (!tz || tz.length > 100) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Validates and normalizes a RecurrenceRule, or throws an Error with a clear message. */
export function validateRecurrenceRule(raw: unknown): RecurrenceRule | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("recurrence must be an object or null");
  }
  const obj = raw as Record<string, unknown>;
  const freq = obj["freq"];
  if (typeof freq !== "string" || !(RECURRENCE_FREQS as readonly string[]).includes(freq)) {
    throw new Error(`recurrence.freq must be one of: ${RECURRENCE_FREQS.join(", ")}`);
  }
  const rawInterval = obj["interval"] === undefined ? 1 : Number(obj["interval"]);
  if (!Number.isInteger(rawInterval) || rawInterval < 1 || rawInterval > 365) {
    throw new Error("recurrence.interval must be an integer between 1 and 365");
  }
  const mode = obj["mode"] === undefined ? "schedule" : obj["mode"];
  if (typeof mode !== "string" || !(RECURRENCE_MODES as readonly string[]).includes(mode)) {
    throw new Error(`recurrence.mode must be one of: ${RECURRENCE_MODES.join(", ")}`);
  }

  const rule: RecurrenceRule = {
    freq: freq as RecurrenceFreq,
    interval: rawInterval,
    mode: mode as RecurrenceMode,
  };

  if (obj["byWeekday"] !== undefined && obj["byWeekday"] !== null) {
    if (!Array.isArray(obj["byWeekday"])) throw new Error("recurrence.byWeekday must be an array of integers 0..6");
    const unique = [...new Set(obj["byWeekday"].map(Number))].sort((a, b) => a - b);
    if (unique.length === 0 || unique.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
      throw new Error("recurrence.byWeekday values must be integers between 0 (Sun) and 6 (Sat)");
    }
    if (rule.freq === "weekly") rule.byWeekday = unique;
  }

  if (obj["byMonthDay"] !== undefined && obj["byMonthDay"] !== null) {
    const md = Number(obj["byMonthDay"]);
    if (!Number.isInteger(md) || (md !== -1 && (md < 1 || md > 31))) {
      throw new Error("recurrence.byMonthDay must be 1..31 or -1");
    }
    if (rule.freq === "monthly") rule.byMonthDay = md;
  }

  if (obj["endDate"] !== undefined && obj["endDate"] !== null && obj["endDate"] !== "") {
    if (typeof obj["endDate"] !== "string" || !isValidIsoDate(obj["endDate"])) {
      throw new Error("recurrence.endDate must be YYYY-MM-DD or null");
    }
    rule.endDate = obj["endDate"];
  }

  if (obj["remainingCount"] !== undefined && obj["remainingCount"] !== null) {
    const rc = Number(obj["remainingCount"]);
    if (!Number.isInteger(rc) || rc < 1 || rc > 9999) {
      throw new Error("recurrence.remainingCount must be an integer between 1 and 9999");
    }
    rule.remainingCount = rc;
  }

  return rule;
}

/** Step forward by one occurrence from `fromIso`. */
function stepOnce(rule: RecurrenceRule, fromIso: string): string {
  switch (rule.freq) {
    case "daily":
      return addUtcDays(fromIso, rule.interval);
    case "weekly": {
      const days = rule.byWeekday && rule.byWeekday.length > 0 ? rule.byWeekday : null;
      if (!days) return addUtcDays(fromIso, 7 * rule.interval);
      const cur = parseUtcDate(fromIso);
      const curDow = cur.getUTCDay();
      // Next matching weekday later in the same Sunday..Saturday week (Monday-first display still maps to Sun=0..Sat=6).
      // Use Monday-first week boundary so "Mon & Thu" wraps cleanly from Thu -> next Mon even when interval > 1.
      const toMonFirst = (d: number) => (d + 6) % 7; // Mon=0 .. Sun=6
      const sortedMon = [...days].sort((a, b) => toMonFirst(a) - toMonFirst(b));
      const curMon = toMonFirst(curDow);
      const laterThisWeek = sortedMon.find((d) => toMonFirst(d) > curMon);
      if (laterThisWeek !== undefined) {
        return addUtcDays(fromIso, toMonFirst(laterThisWeek) - curMon);
      }
      // Jump to the first matching weekday in the week `interval` weeks ahead.
      const firstNext = sortedMon[0]!;
      const deltaDays = 7 * rule.interval - curMon + toMonFirst(firstNext);
      return addUtcDays(fromIso, deltaDays);
    }
    case "monthly":
      return addUtcMonths(fromIso, rule.interval, rule.byMonthDay);
    case "yearly":
      return addUtcYears(fromIso, rule.interval);
  }
}

/**
 * Computes the next due date and updated rule when completing a recurring task.
 * Returns null if the recurrence series has ended (remainingCount exhausted or past endDate).
 */
export function computeNextOccurrence(
  rule: RecurrenceRule,
  dueDate: string | null,
  completedDateIso: string,
): { nextDueDate: string; nextRule: RecurrenceRule } | null {
  if (rule.remainingCount !== undefined && rule.remainingCount !== null && rule.remainingCount <= 1) {
    return null;
  }

  let nextDueDate: string;
  if (rule.mode === "completion") {
    nextDueDate = stepOnce(rule, completedDateIso);
  } else {
    const anchor = dueDate ?? completedDateIso;
    nextDueDate = stepOnce(rule, anchor);
    // Avoid creating backdated overdue ghost tasks when an overdue schedule-based task is completed late.
    let guard = 0;
    while (nextDueDate < completedDateIso && guard < 1000) {
      nextDueDate = stepOnce(rule, nextDueDate);
      guard++;
    }
  }

  if (rule.endDate && nextDueDate > rule.endDate) {
    return null;
  }

  const nextRule: RecurrenceRule = {
    ...rule,
    ...(rule.remainingCount !== undefined && rule.remainingCount !== null
      ? { remainingCount: rule.remainingCount - 1 }
      : {}),
  };

  return { nextDueDate, nextRule };
}

/**
 * Resolves a local calendar date (`YYYY-MM-DD`) + local wall-clock time (`HH:MM`, default `09:00`)
 * in an IANA timezone to an exact UTC epoch timestamp in milliseconds, minus `offsetMinutes`.
 * Uses Intl.DateTimeFormat (zero external dependencies) with a 2-pass DST refinement.
 */
export function computeReminderEpochMs(
  dueDate: string,
  dueTime: string | null,
  dueTz: string | null,
  offsetMinutes = 0,
): number {
  const [y, m, d] = dueDate.split("-").map(Number);
  const [hh, mm] = (dueTime && isValidDueTime(dueTime) ? dueTime : "09:00").split(":").map(Number);
  const tz = dueTz && isValidIanaTimezone(dueTz) ? dueTz : "UTC";

  const targetAsUtc = Date.UTC(y!, m! - 1, d, hh, mm, 0, 0);
  if (tz === "UTC") {
    return targetAsUtc - offsetMinutes * 60_000;
  }

  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  const tzOffsetMs = (utcMs: number): number => {
    const parts = fmt.formatToParts(new Date(utcMs));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    const asLocalUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
    return asLocalUtc - utcMs;
  };

  // Pass 1: estimate offset at targetAsUtc. Pass 2: refine for DST boundary crossings.
  const guess1 = targetAsUtc - tzOffsetMs(targetAsUtc);
  const resolved = targetAsUtc - tzOffsetMs(guess1);
  return resolved - offsetMinutes * 60_000;
}

const WEEKDAY_SHORT_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const WEEKDAY_SHORT_ES = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"] as const;

export function formatRecurrenceSummary(rule: RecurrenceRule, locale: "en" | "es" = "en"): string {
  const es = locale === "es";
  const n = rule.interval;
  const suffix = rule.mode === "completion" ? (es ? " al completar" : " after completion") : "";

  if (rule.freq === "daily") {
    const base = n === 1 ? (es ? "Todos los días" : "Every day") : es ? `Cada ${n} días` : `Every ${n} days`;
    return `${base}${suffix}`;
  }

  if (rule.freq === "weekly") {
    const days = rule.byWeekday && rule.byWeekday.length > 0 ? rule.byWeekday : null;
    if (days && n === 1 && days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))) {
      return `${es ? "Días hábiles (L–V)" : "Weekdays (Mon–Fri)"}${suffix}`;
    }
    if (days && days.length > 0) {
      const names = es ? WEEKDAY_SHORT_ES : WEEKDAY_SHORT_EN;
      const toMonFirst = (d: number) => (d + 6) % 7;
      const ordered = [...days].sort((a, b) => toMonFirst(a) - toMonFirst(b)).map((d) => names[d]!);
      const joined = ordered.length > 1
        ? `${ordered.slice(0, -1).join(", ")} ${es ? "y" : "&"} ${ordered[ordered.length - 1]}`
        : ordered[0]!;
      const prefix = n === 1 ? (es ? "Cada" : "Every") : es ? `Cada ${n} sem ·` : `Every ${n} wks ·`;
      return `${prefix} ${joined}${suffix}`;
    }
    const base = n === 1 ? (es ? "Cada semana" : "Every week") : es ? `Cada ${n} semanas` : `Every ${n} weeks`;
    return `${base}${suffix}`;
  }

  if (rule.freq === "monthly") {
    const base = n === 1 ? (es ? "Cada mes" : "Every month") : es ? `Cada ${n} meses` : `Every ${n} months`;
    const dayPart =
      rule.byMonthDay === -1
        ? es
          ? " (último día)"
          : " (last day)"
        : rule.byMonthDay
          ? es
            ? ` (día ${rule.byMonthDay})`
            : ` (day ${rule.byMonthDay})`
          : "";
    return `${base}${dayPart}${suffix}`;
  }

  const base = n === 1 ? (es ? "Cada año" : "Every year") : es ? `Cada ${n} años` : `Every ${n} years`;
  return `${base}${suffix}`;
}
