type TaskFields = {
  title?: unknown;
  dueDate?: unknown;
  dueTime?: unknown;
  dueTz?: unknown;
  priority?: unknown;
  recurrence?: unknown;
  subtasks?: unknown;
  reminders?: unknown;
  notes?: unknown;
  assignedTo?: unknown;
};

export type NewTaskInput = TaskFields & { tags?: unknown };

export type TaskUpdateInput = TaskFields & {
  taskId: number;
  done?: unknown;
  projectId?: unknown;
  addTags?: unknown;
  removeTags?: unknown;
};

/** The fields a task update may carry; anything else in a request body is ignored. */
export function pickTaskUpdate(raw: Record<string, unknown>): Omit<TaskUpdateInput, "taskId"> {
  return {
    title: raw["title"],
    done: raw["done"],
    dueDate: raw["dueDate"],
    dueTime: raw["dueTime"],
    dueTz: raw["dueTz"],
    priority: raw["priority"],
    recurrence: raw["recurrence"],
    subtasks: raw["subtasks"],
    reminders: raw["reminders"],
    notes: raw["notes"],
    assignedTo: raw["assignedTo"],
    projectId: raw["projectId"],
  };
}
