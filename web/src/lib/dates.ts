// Local calendar date helpers (YYYY-MM-DD, no timezone drift).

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

export function formatDueDate(iso: string): { label: string; tone: DueTone } {
  const today = todayIso();
  const tomorrow = addDaysIso(1);
  if (iso < today) {
    const dt = parseIsoDate(iso);
    const label = dt.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    return { label: `Overdue · ${label}`, tone: "overdue" };
  }
  if (iso === today) return { label: "Today", tone: "today" };
  if (iso === tomorrow) return { label: "Tomorrow", tone: "soon" };
  const dt = parseIsoDate(iso);
  const sameYear = dt.getFullYear() === new Date().getFullYear();
  const label = dt.toLocaleDateString(
    undefined,
    sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" },
  );
  return { label, tone: "normal" };
}

export function formatDayHeading(iso: string): string {
  const today = todayIso();
  const tomorrow = addDaysIso(1);
  const dt = parseIsoDate(iso);
  const datePart = dt.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  if (iso === today) return `Today · ${datePart}`;
  if (iso === tomorrow) return `Tomorrow · ${datePart}`;
  return datePart;
}
