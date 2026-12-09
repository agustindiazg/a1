// The API paths that name a task or a subtask. They take a ServerId, so a temporary id (a row the
// server hasn't confirmed yet) can't type-check into a request: wait for the confirmation first
// (temp-ids.ts `whenConfirmed`). store.ts builds every task and subtask path through these
// (test/web-branded-ids.test.ts checks both).
import type { ServerId, TempId } from "./temp-ids";

type TaskAction = "subtasks" | "reminders" | "restore" | "undo-recurrence";

export const taskPath = (id: ServerId, action?: TaskAction): string => `/api/tasks/${id}${action ? `/${action}` : ""}`;

export const subtaskPath = (id: ServerId, action?: "promote"): string => `/api/subtasks/${id}${action ? `/${action}` : ""}`;

/**
 * A task path for the offline outbox, which may name a task created offline by its temporary id: the
 * outbox sends it only after that creation, with the real id swapped in (store.ts `remapPath`).
 */
export const queuedTaskPath = (id: ServerId | TempId, action?: "restore" | "subtasks" | "reminders"): string => `/api/tasks/${id}${action ? `/${action}` : ""}`;

/**
 * A subtask path for the offline outbox, which may name a subtask that exists only here (added to a task
 * created offline, or created with it) by its temporary id: sent after that creation, with the real id.
 */
export const queuedSubtaskPath = (id: ServerId | TempId, action?: "promote"): string => `/api/subtasks/${id}${action ? `/${action}` : ""}`;
