import type { ProjectSortMode, Task } from "../../../shared/types.ts";

/** Sortable key: dated tasks by date then time (timed before all-day), undated last. */
function dueKey(task: Task): string {
  return task.dueDate ? `${task.dueDate} ${task.dueTime ?? "99:99"}` : "9999-99-99 99:99";
}

/**
 * Comparator for a Manual / Priority / Due date choice. Priority and Due date fall back to
 * `manual` for ties, so callers only say what "manual" means for their view.
 */
export function compareBySort(mode: ProjectSortMode, manual: (a: Task, b: Task) => number): (a: Task, b: Task) => number {
  return (a, b) => {
    if (mode === "priority" && b.priority !== a.priority) return b.priority - a.priority;
    if (mode === "due") {
      const ak = dueKey(a);
      const bk = dueKey(b);
      if (ak !== bk) return ak < bk ? -1 : 1;
      if (b.priority !== a.priority) return b.priority - a.priority;
    }
    return manual(a, b);
  };
}
