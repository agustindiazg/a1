// Local calendar date helpers (YYYY-MM-DD, no timezone drift).

import { getLocale, type Locale } from "./i18n.ts";

function localeTag(locale: Locale): string {
  return locale === "es" ? "es" : "en";
}

function capitalize(str: string): string {
  return str ? str[0]!.toUpperCase() + str.slice(1) : str;
}

export function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function todayIso(): string {
  return toIsoDate(new Date());
}

export function addDaysIso(days: number, from = new Date()): string {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + days);
  return toIsoDate(d);
}

export function parseIsoDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y!, m! - 1, d!);
}

export function isOverdue(iso: string | null): boolean {
  return iso !== null && iso < todayIso();
}

export function isDueToday(iso: string | null): boolean {
  return iso !== null && iso === todayIso();
}

export function isDueTodayOrOverdue(iso: string | null): boolean {
  return iso !== null && iso <= todayIso();
}

export function isUpcoming(iso: string | null, days = 7): boolean {
  if (!iso) return false;
  return iso <= addDaysIso(days);
}

export type DueTone = "overdue" | "today" | "soon" | "normal";

export function formatDueDate(iso: string, locale: Locale = getLocale()): { label: string; tone: DueTone } {
  const today = todayIso();
  const tomorrow = addDaysIso(1);
  const tag = localeTag(locale);
  if (iso < today) {
    const dt = parseIsoDate(iso);
    const label = dt.toLocaleDateString(tag, { month: "short", day: "numeric" });
    return { label: locale === "es" ? `Vencida · ${label}` : `Overdue · ${label}`, tone: "overdue" };
  }
  if (iso === today) return { label: locale === "es" ? "Hoy" : "Today", tone: "today" };
  if (iso === tomorrow) return { label: locale === "es" ? "Mañana" : "Tomorrow", tone: "soon" };
  const dt = parseIsoDate(iso);
  const sameYear = dt.getFullYear() === new Date().getFullYear();
  const label = dt.toLocaleDateString(
    tag,
    sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" },
  );
  return { label, tone: "normal" };
}

export function formatDueDateTime(
  iso: string,
  dueTime: string | null,
  locale: Locale = getLocale(),
): { label: string; tone: DueTone } {
  const base = formatDueDate(iso, locale);
  if (!dueTime) return base;
  // If due today and the local wall-clock time has already passed, mark overdue.
  let tone = base.tone;
  if (tone === "today") {
    const now = new Date();
    const cur = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    if (dueTime < cur) tone = "overdue";
  }
  return { label: `${base.label} · ${dueTime}`, tone };
}

export function localTimezone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

export function formatDayHeading(iso: string, locale: Locale = getLocale()): string {
  const today = todayIso();
  const tomorrow = addDaysIso(1);
  const dt = parseIsoDate(iso);
  const datePart = capitalize(dt.toLocaleDateString(localeTag(locale), { weekday: "short", month: "short", day: "numeric" }));
  if (iso === today) return locale === "es" ? `Hoy · ${datePart}` : `Today · ${datePart}`;
  if (iso === tomorrow) return locale === "es" ? `Mañana · ${datePart}` : `Tomorrow · ${datePart}`;
  return datePart;
}

export function formatTodaySubtitle(locale: Locale = getLocale()): string {
  const formatted = new Date().toLocaleDateString(localeTag(locale), {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
  return capitalize(formatted);
}

/** "2 minutes ago", "yesterday"… in the given locale. */
export function formatRelativeTime(ts: number, locale: Locale = getLocale()): string {
  const seconds = Math.round((ts - Date.now()) / 1000);
  const fmt = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const abs = Math.abs(seconds);
  if (abs < 60) return fmt.format(0, "second");
  if (abs < 3600) return fmt.format(Math.round(seconds / 60), "minute");
  if (abs < 86400) return fmt.format(Math.round(seconds / 3600), "hour");
  if (abs < 86400 * 30) return fmt.format(Math.round(seconds / 86400), "day");
  return fmt.format(Math.round(seconds / (86400 * 30)), "month");
}
