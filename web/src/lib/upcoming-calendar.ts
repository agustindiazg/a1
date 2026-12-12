import { addDaysIso, parseIsoDate, toIsoDate } from "./dates.ts";
import type { Task } from "../../../shared/types.ts";

export function weekStart(day: string): string {
  const date = parseIsoDate(day);
  return addDaysIso(-((date.getDay() + 6) % 7), date);
}

export function calendarDays(day: string, monthOpen: boolean): string[] {
  const date = parseIsoDate(day);
  const first = monthOpen ? `${day.slice(0, 7)}-01` : day;
  const start = parseIsoDate(weekStart(first));
  const daysInMonth = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  const count = monthOpen ? Math.ceil((((parseIsoDate(first).getDay() + 6) % 7) + daysInMonth) / 7) * 7 : 7;
  return Array.from({ length: count }, (_, i) => addDaysIso(i, start));
}

export function shiftCalendarMonth(day: string, delta: number): string {
  const date = parseIsoDate(day);
  return toIsoDate(new Date(date.getFullYear(), date.getMonth() + delta, 1));
}

export function buildUpcomingPlan<T extends Pick<Task, "done" | "projectId" | "dueDate" | "dueTime" | "priority" | "position" | "createdAt" | "assignedTo">>(
  tasks: Iterable<T>, projectIds: ReadonlySet<number>, today: string, userId: number | undefined,
) {
  const byDay = new Map<string, T[]>();
  const overdue: T[] = [];
  const undated: T[] = [];
  for (const task of tasks) {
    if (task.done || !projectIds.has(task.projectId)) continue;
    if (task.dueDate) {
      const day = byDay.get(task.dueDate) ?? [];
      day.push(task);
      byDay.set(task.dueDate, day);
      if (task.dueDate < today) overdue.push(task);
    } else if (task.assignedTo === null || task.assignedTo === userId) {
      undated.push(task);
    }
  }
  const byTime = (a: T, b: T) => (a.dueTime ?? "99:99").localeCompare(b.dueTime ?? "99:99");
  for (const day of byDay.values()) day.sort((a, b) => byTime(a, b) || b.priority - a.priority || b.position - a.position);
  overdue.sort((a, b) => (a.dueDate ?? "").localeCompare(b.dueDate ?? "") || byTime(a, b));
  undated.sort((a, b) => b.priority - a.priority || b.createdAt - a.createdAt);
  return { byDay, overdue, undated };
}
