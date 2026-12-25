// Database writes shared by HTTP, MCP and note edits. The caller owns the transaction and events.
import { db, isProjectMember, one, type TaskRow } from "./db.ts";
import { HttpError } from "./http.ts";
import { requireCan } from "./permissions.ts";
import { parseTagChange, retag, setEntityTags } from "./tags.ts";
import type { NewTaskInput, TaskUpdateInput } from "./task-input.ts";
import {
  parseStoredRecurrence,
  recalculateOffsetReminders,
  replaceRemindersForTask,
  spawnNextRecurrence,
} from "./task-schedule.ts";
import { getTask, nextTaskPosition, parseAssignee, userTimezone, type NewTask } from "./tasks.ts";
import {
  parseDueDate,
  parseDueTime,
  parseDueTz,
  parsePriority,
  parseRecurrence,
  parseSubtaskInputs,
  parseReminderInputs,
  parseTags,
  rejectTaskNotes,
  text,
} from "./validation.ts";

const q = {
  userByName: db.prepare("SELECT id FROM users WHERE username = ?"),
  insertTask: db.prepare(
    `INSERT INTO tasks
      (project_id, title, position, due_date, due_time, due_tz, priority, recurrence, assigned_to, tags,
       created_by, created_via_token_id, created_via_name, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ),
};

/** Who is editing. `tokenId`/`tokenName` name the API token or MCP connection, if any, so completions record it. */
export type TaskActor = {
  id: number;
  allowedProjectIds?: ReadonlySet<number> | null;
  tokenId?: number | null;
  tokenName?: string | null;
};
export type TaskCreator = { id: number; tokenId: number | null; tokenName: string | null };

export type TaskSurface = "rest" | "mcp";

function parseMcpAssignee(value: unknown, projectId: number): number | null {
  if (value === null || typeof value === "number") return parseAssignee(value, projectId);
  if (typeof value !== "string") throw new HttpError(400, "assignedTo must be a member user id, username, or null");
  const cleaned = value.trim().replace(/^@/, "");
  if (!cleaned) return null;
  if (/^\d+$/.test(cleaned) && isProjectMember(projectId, Number(cleaned))) return Number(cleaned);
  const found = one<{ id: number }>(q.userByName, cleaned);
  if (found && isProjectMember(projectId, found.id)) return found.id;
  throw new HttpError(400, "Assignee must be a member of this project");
}

function parseTargetProject(surface: TaskSurface, raw: unknown): number {
  const id = Number(raw);
  switch (surface) {
    case "rest":
      if (!Number.isInteger(id)) throw new HttpError(400, "Invalid projectId");
      return id;
    case "mcp":
      if (!Number.isInteger(id) || id < 1) throw new HttpError(400, "Invalid projectId");
      return id;
  }
}

function parseAssigneeFrom(surface: TaskSurface, raw: unknown, projectId: number): number | null {
  switch (surface) {
    case "rest":
      return parseAssignee(raw, projectId);
    case "mcp":
      return parseMcpAssignee(raw, projectId);
  }
}

function newTaskDates(input: NewTaskInput, userId: number, surface: TaskSurface) {
  const dueDate = input.dueDate === undefined ? null : parseDueDate(input.dueDate);
  const dueTime = input.dueTime === undefined ? null : parseDueTime(input.dueTime);
  const missingDate = dueTime && !dueDate;
  if (surface === "mcp" && missingDate) throw new HttpError(400, "dueDate is required when dueTime is set");
  const dueTz = input.dueTz === undefined ? (dueTime ? userTimezone(userId) : null) : parseDueTz(input.dueTz);
  if (missingDate) throw new HttpError(400, "dueDate is required when dueTime is set");
  return { dueDate, dueTime, dueTz };
}

/** Keep each API's first validation error. HTTP has already checked tags before the retry lookup. */
export function parseNewTask(
  input: NewTaskInput,
  projectId: number,
  userId: number,
  source: { surface: "rest"; tags: string[] } | { surface: "mcp" },
): NewTask {
  const restTitle = source.surface === "rest" ? text(input.title, "Title") : undefined;
  const dates = newTaskDates(input, userId, source.surface);
  if (source.surface === "mcp") rejectTaskNotes(input.notes);
  const title = restTitle ?? text(input.title, "Title");
  const details = newTaskDetails(input, projectId, source.surface);
  if (source.surface === "rest") rejectTaskNotes(input.notes);
  const tags = source.surface === "rest" ? source.tags : parseTags(input.tags);
  return { title, ...dates, ...details, tags };
}

function newTaskDetails(input: NewTaskInput, projectId: number, surface: TaskSurface) {
  return {
    priority: input.priority === undefined ? 0 : parsePriority(input.priority),
    recurrence: input.recurrence === undefined ? null : parseRecurrence(input.recurrence),
    subtasks: input.subtasks === undefined ? [] : parseSubtaskInputs(input.subtasks),
    reminders: input.reminders === undefined ? [] : parseReminderInputs(input.reminders),
    assignedTo: input.assignedTo === undefined ? null : parseAssigneeFrom(surface, input.assignedTo, projectId),
  };
}

function replaceSubtasksForTask(taskId: number, items: NewTask["subtasks"], now: number): void {
  db.prepare("DELETE FROM subtasks WHERE task_id = ?").run(taskId);
  const ins = db.prepare(
    "INSERT INTO subtasks (task_id, title, done, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  items.forEach((s, i) => {
    ins.run(taskId, s.title, s.done ? 1 : 0, (i + 1) * 1024, now, now);
  });
}

/** Inserts one task with its subtasks and reminders (call inside tx). */
function insertTask(
  creator: TaskCreator,
  projectId: number,
  item: NewTask,
  { position, ts }: { position: number; ts: number },
): TaskRow {
  const { dueDate, dueTime, dueTz } = item;
  const { lastInsertRowid } = q.insertTask.run(
    projectId,
    item.title,
    position,
    dueDate,
    dueTime,
    dueTz,
    item.priority,
    item.recurrence ? JSON.stringify(item.recurrence) : null,
    item.assignedTo,
    JSON.stringify(item.tags),
    creator.id,
    creator.tokenId,
    creator.tokenName,
    ts,
    ts,
  );
  const id = Number(lastInsertRowid);
  if (item.subtasks.length > 0) replaceSubtasksForTask(id, item.subtasks, ts);
  if (item.reminders.length) replaceRemindersForTask(id, item, item.reminders, { userId: creator.id, now: ts });
  return getTask(id);
}

/**
 * Inserts tasks on top of a project (call inside tx). Lists sort by position DESC, createdAt DESC, so
 * the items get descending positions and timestamps to keep their given top-to-bottom order.
 * One implementation for REST create, REST bulk paste and MCP add_tasks.
 */
export function insertTasks(
  creator: TaskCreator,
  projectId: number,
  items: readonly NewTask[],
  now: number,
): TaskRow[] {
  const basePos = nextTaskPosition(projectId);
  return items.map((item, i) => {
    const rank = items.length - 1 - i;
    return insertTask(creator, projectId, item, { position: basePos + rank * 1024, ts: now + rank });
  });
}

type Edit = TaskUpdateInput & { position?: unknown };
export type TaskUpdateResult = {
  existing: TaskRow;
  updatedRow: TaskRow;
  nextRow: TaskRow | null;
  movedFrom: number | null;
};

function updatedDates(existing: TaskRow, input: Edit, userId: number) {
  const dueDate = input.dueDate === undefined ? existing.due_date : parseDueDate(input.dueDate);
  let dueTime = input.dueTime === undefined ? existing.due_time : parseDueTime(input.dueTime);
  if (dueDate === null) dueTime = null;
  let dueTz = input.dueTz === undefined ? existing.due_tz : parseDueTz(input.dueTz);
  if (dueTime && !dueTz) dueTz = userTimezone(userId);

  const dueChanged = dueDate !== existing.due_date || dueTime !== existing.due_time || dueTz !== existing.due_tz;
  return { dueDate, dueTime, dueTz, dueChanged };
}

function updatedDetails(existing: TaskRow, input: Edit) {
  const priority = input.priority === undefined ? parsePriority(existing.priority) : parsePriority(input.priority);
  const recurrence =
    input.recurrence === undefined ? parseStoredRecurrence(existing.recurrence) : parseRecurrence(input.recurrence);
  const subtasksInput = input.subtasks === undefined ? undefined : parseSubtaskInputs(input.subtasks);
  const remindersInput = input.reminders === undefined ? undefined : parseReminderInputs(input.reminders);
  rejectTaskNotes(input.notes);
  const tagChange =
    input.addTags === undefined && input.removeTags === undefined
      ? null
      : parseTagChange({ add: input.addTags, remove: input.removeTags });

  return { priority, recurrence, subtasksInput, remindersInput, tagChange };
}

function destination(user: TaskActor, existing: TaskRow, input: Edit, surface: TaskSurface) {
  let nextProjectId = existing.project_id;
  if (input.projectId !== undefined) {
    nextProjectId = parseTargetProject(surface, input.projectId);
    requireCan(user, nextProjectId, "edit-tasks");
  }
  let assignedTo: number | null;
  if (input.assignedTo !== undefined) {
    assignedTo = parseAssigneeFrom(surface, input.assignedTo, nextProjectId);
  } else if (
    nextProjectId !== existing.project_id &&
    existing.assigned_to !== null &&
    !isProjectMember(nextProjectId, existing.assigned_to)
  ) {
    assignedTo = null;
  } else {
    assignedTo = existing.assigned_to;
  }

  return { nextProjectId, assignedTo };
}

function updatedPosition(existing: TaskRow, input: Edit, nextProjectId: number) {
  let position = existing.position;
  if (input.position !== undefined) {
    if (typeof input.position !== "number" || !Number.isFinite(input.position))
      throw new HttpError(400, "position must be a finite number");
    position = input.position;
  } else if (nextProjectId !== existing.project_id) {
    position = nextTaskPosition(nextProjectId);
  }

  return position;
}

function updatedCompletion(existing: TaskRow, input: Edit, actor: TaskActor) {
  const done = input.done === undefined ? existing.done === 1 : input.done === true;
  if (!done) return { done, completedBy: null, viaTokenId: null, viaName: null };
  if (existing.done) {
    return {
      done,
      completedBy: existing.completed_by,
      viaTokenId: existing.completed_via_token_id,
      viaName: existing.completed_via_name,
    };
  }
  return { done, completedBy: actor.id, viaTokenId: actor.tokenId ?? null, viaName: actor.tokenName ?? null };
}

function updateRelatedRows(
  existing: TaskRow,
  { subtasksInput, remindersInput, tagChange }: ReturnType<typeof updatedDetails>,
  dates: ReturnType<typeof updatedDates>,
  actor: { userId: number; now: number },
): void {
  if (subtasksInput !== undefined) replaceSubtasksForTask(existing.id, subtasksInput, actor.now);
  const tags = tagChange ? retag(existing.tags, tagChange) : null;
  if (tags) setEntityTags.tasks.run(JSON.stringify(tags), existing.id);
  if (remindersInput !== undefined) {
    replaceRemindersForTask(existing.id, dates, remindersInput, actor);
  } else if (dates.dueChanged) {
    recalculateOffsetReminders(existing.id, dates);
  }
}

/** Applies one edit inside the caller's transaction, including any dependent rows. */
export function applyTaskUpdate(user: TaskActor, input: Edit, surface: TaskSurface, now: number): TaskUpdateResult {
  const existing = getTask(input.taskId);
  requireCan(user, existing.project_id, "edit-tasks");
  const title = input.title === undefined ? existing.title : text(input.title, "Title");
  const { done, completedBy, viaTokenId, viaName } = updatedCompletion(existing, input, user);
  const dates = updatedDates(existing, input, user.id);
  const { dueDate, dueTime, dueTz } = dates;
  const details = updatedDetails(existing, input);
  const { priority, recurrence } = details;
  const { nextProjectId, assignedTo } = destination(user, existing, input, surface);
  const position = updatedPosition(existing, input, nextProjectId);

  db.prepare(
    `UPDATE tasks SET project_id = ?, title = ?, done = ?, position = ?, due_date = ?, due_time = ?, due_tz = ?,
       priority = ?, recurrence = ?, assigned_to = ?, completed_by = ?, completed_via_token_id = ?,
       completed_via_name = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    nextProjectId,
    title,
    done ? 1 : 0,
    position,
    dueDate,
    dueTime,
    dueTz,
    priority,
    recurrence ? JSON.stringify(recurrence) : null,
    assignedTo,
    completedBy,
    viaTokenId,
    viaName,
    now,
    existing.id,
  );
  updateRelatedRows(existing, details, dates, { userId: user.id, now });

  let nextRow: TaskRow | null = null;
  if (!existing.done && done && recurrence) {
    nextRow = spawnNextRecurrence(getTask(existing.id), recurrence, user.id, now);
  }
  const updatedRow = getTask(existing.id);
  return {
    existing,
    updatedRow,
    nextRow,
    movedFrom: nextProjectId !== existing.project_id ? existing.project_id : null,
  };
}
