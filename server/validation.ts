// Input validation shared by HTTP and MCP handlers. Database-dependent checks stay with the caller.
import { isOneOf, isRecord } from "../shared/decode.ts";
import { isValidDueTime, isValidIanaTimezone, isValidIsoDate, validateRecurrenceRule } from "../shared/recurrence.ts";
import {
  type AVATAR_TYPES,
  NOTE_BODY_MAX_BYTES,
  NOTE_COMMENT_MAX_BYTES,
  NOTE_TITLE_MAX,
  type NoteEdit,
  DISPLAY_NAME_MAX,
  GUEST_PREFIX,
  INVITE_POLICIES,
  PROJECT_COLORS,
  PROJECT_COVERS,
  PROJECT_DESCRIPTION_MAX_LENGTH,
  PROJECT_ICON_MAX_UNITS,
  PASSWORD_MIN,
  USERNAME_MAX,
  USERNAME_PATTERN,
  TASK_PRIORITIES,
  type InvitePolicy,
  type ProjectColor,
  type ProjectCover,
  type TaskPriority,
  type RecurrenceRule,
  type ReminderInput,
} from "../shared/types.ts";
import { cleanTag, TAG_LIMIT, TAG_MAX_LENGTH, uniqueTags } from "../shared/tags.ts";
import { HttpError } from "./http.ts";

export function text(value: unknown, field: string, max = 500): string {
  if (typeof value !== "string" || !value.trim()) throw new HttpError(400, `${field} is required`);
  if (value.length > max) throw new HttpError(400, `${field} is too long`);
  return value.trim();
}

// ---------- account validation (rules live in shared/types.ts so the client can mirror them) ----------

export function parseUsername(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new HttpError(400, "Username is required");
  const username = value.trim();
  if (username.length > USERNAME_MAX) throw new HttpError(400, `Username must be at most ${USERNAME_MAX} characters`);
  if (!USERNAME_PATTERN.test(username)) throw new HttpError(400, "Username may only contain letters, numbers, _ . -");
  // guest_, guest. and guest- all read as guest accounts.
  if (/^guest[_.-]/i.test(username)) {
    throw new HttpError(400, `Usernames starting with "${GUEST_PREFIX}" are reserved for guests`);
  }
  if (!/[a-z0-9]/i.test(username)) throw new HttpError(400, "Username needs at least one letter or number");
  return username;
}

export function parsePassword(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length < PASSWORD_MIN) {
    throw new HttpError(400, `${field} must be at least ${PASSWORD_MIN} characters`);
  }
  if (value.length > 1024) throw new HttpError(400, `${field} is too long`);
  return value;
}

export function parseDisplayName(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new HttpError(400, "displayName must be a string or null");
  const name = value.trim();
  if (!name) return null;
  const characters = Array.from(name);
  if (characters.length > DISPLAY_NAME_MAX)
    throw new HttpError(400, `Display name must be at most ${DISPLAY_NAME_MAX} characters`);
  if (characters.some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127))
    throw new HttpError(400, "Display name can't contain control characters");
  // Format characters (right-to-left overrides, zero-width spaces, bidi isolates) can make one name
  // look like another or hide text; a leading @ would read as someone's username.
  if (/\p{Cf}/u.test(name)) throw new HttpError(400, "Display name can't contain invisible or direction characters");
  if (name.startsWith("@")) throw new HttpError(400, "Display name can't start with @");
  return name;
}

export function parseEmail(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new HttpError(400, "email must be a string or null");
  const email = value.trim().toLowerCase();
  if (!email) return null;
  if (!hasEmailShape(email)) throw new HttpError(400, "That doesn't look like an email address");
  return email;
}

function hasEmailShape(email: string): boolean {
  const at = email.indexOf("@");
  const domain = email.slice(at + 1);
  return (
    email.length <= 254 &&
    at > 0 &&
    at === email.lastIndexOf("@") &&
    !/\s/.test(email) &&
    domain.includes(".") &&
    !domain.startsWith(".") &&
    !domain.endsWith(".")
  );
}

type AvatarType = (typeof AVATAR_TYPES)[number];

export function matchesMagic(type: AvatarType, b: Buffer): boolean {
  switch (type) {
    case "image/png":
      return b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case "image/jpeg":
      return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case "image/webp":
      return b.length >= 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP";
  }
}

// ---------- project settings validation (rules in shared/types.ts) ----------

/** One emoji (a single grapheme with an emoji in it), or null to clear. */
// Exactly one emoji from Unicode's RGI project (flags, keycaps, skin tones, standard ZWJ sequences).
// Built with `new RegExp` because the `v` flag is newer than the TypeScript target.
const SINGLE_EMOJI = new RegExp("^\\p{RGI_Emoji}$", "v");

/** The icon to store, or a 400. Text-style symbols (☺, ©) get the emoji variation selector added. */
export function parseIcon(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new HttpError(400, "icon must be a string or null");
  const icon = value.trim();
  if (icon.length === 0) throw new HttpError(400, "Icon can't be empty (send null to remove it)");
  if (icon.length > PROJECT_ICON_MAX_UNITS) throw new HttpError(400, "Icon is too long");
  if (SINGLE_EMOJI.test(icon)) return icon;
  if (SINGLE_EMOJI.test(icon + "\uFE0F")) return icon + "\uFE0F";
  throw new HttpError(400, "Icon must be a single emoji");
}

export function parseDescription(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new HttpError(400, "description must be a string or null");
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > PROJECT_DESCRIPTION_MAX_LENGTH) {
    throw new HttpError(400, `Description must be at most ${PROJECT_DESCRIPTION_MAX_LENGTH} characters`);
  }
  return trimmed;
}

export function parseCover(value: unknown): ProjectCover | null {
  if (value === null) return null;
  if (!isOneOf(PROJECT_COVERS, value))
    throw new HttpError(400, `cover must be one of: ${PROJECT_COVERS.join(", ")}, or null`);
  return value;
}

export function parseColor(value: unknown): ProjectColor | null {
  if (value === null) return null;
  if (!isOneOf(PROJECT_COLORS, value))
    throw new HttpError(400, `color must be one of: ${PROJECT_COLORS.join(", ")}, or null`);
  return value;
}

export function parseInvitePolicy(value: unknown): InvitePolicy {
  if (!isOneOf(INVITE_POLICIES, value))
    throw new HttpError(400, `invitePolicy must be one of: ${INVITE_POLICIES.join(", ")}`);
  return value;
}

// Task fields

export function parseDueDate(value: unknown): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new HttpError(400, "dueDate must be YYYY-MM-DD or null");
  }
  if (!isValidIsoDate(value)) {
    throw new HttpError(400, "Invalid calendar date");
  }
  return value;
}

/** Tasks lost their descriptions: context lives in a note, with the task as one of its checkbox lines. */
export function rejectTaskNotes(value: unknown): void {
  if (value !== undefined) {
    throw new HttpError(
      400,
      "Tasks don't have notes anymore: write the context in a note, with the task as a checkbox line in it",
    );
  }
}

export function parsePriority(value: unknown): TaskPriority {
  if (value === null || value === undefined) return 0;
  const n = Number(value);
  if (!isOneOf(TASK_PRIORITIES, n)) throw new HttpError(400, "priority must be 0, 1, 2, or 3");
  return n;
}

export function parseDueTime(value: unknown): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !isValidDueTime(value)) {
    throw new HttpError(400, "dueTime must be HH:MM (24h) or null");
  }
  return value;
}

export function parseDueTz(value: unknown): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !isValidIanaTimezone(value.trim())) {
    throw new HttpError(400, "dueTz must be a valid IANA timezone or null");
  }
  return value.trim();
}

export function parseRecurrence(value: unknown): RecurrenceRule | null {
  try {
    return validateRecurrenceRule(value);
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : "Invalid recurrence rule");
  }
}

export function parseSubtaskInputs(value: unknown): { title: string; done: boolean }[] {
  if (!Array.isArray(value)) throw new HttpError(400, "subtasks must be an array");
  if (value.length > 50) throw new HttpError(400, "At most 50 subtasks per task");
  return value.map((item) => {
    if (typeof item === "string") return { title: text(item, "Subtask title"), done: false };
    if (isRecord(item)) return { title: text(item["title"], "Subtask title"), done: item["done"] === true };
    throw new HttpError(400, "Each subtask must be a string or { title, done? }");
  });
}

export function parseReminderInputs(value: unknown): ReminderInput[] {
  if (!Array.isArray(value)) throw new HttpError(400, "reminders must be an array");
  if (value.length > 5) throw new HttpError(400, "At most 5 reminders per task");
  return value.map((item) => {
    if (!isRecord(item)) throw new HttpError(400, "Each reminder must be an object");
    const out: ReminderInput = {};
    if (item["offsetMinutes"] !== undefined) out.offsetMinutes = reminderOffset(item["offsetMinutes"]);
    if (item["remindAt"] !== undefined) {
      const ts = Number(item["remindAt"]);
      if (!Number.isFinite(ts) || ts <= 0) throw new HttpError(400, "reminder.remindAt must be a positive timestamp");
      out.remindAt = Math.round(ts);
    }
    if (out.offsetMinutes === undefined && out.remindAt === undefined) out.offsetMinutes = 0;
    return out;
  });
}

function reminderOffset(value: unknown): number | null {
  if (value === null) return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 43200) {
    throw new HttpError(400, "reminder.offsetMinutes must be an integer between 0 and 43200");
  }
  return n;
}

const NOTE_EDITS_MAX = 50;

export function parseNoteTitle(value: unknown): string {
  if (typeof value !== "string") throw new HttpError(400, "title must be a string");
  const title = value.trim();
  if (!title) throw new HttpError(400, "Title can't be empty");
  if (title.length > NOTE_TITLE_MAX) throw new HttpError(400, `Title is too long (max ${NOTE_TITLE_MAX} characters)`);
  return title;
}

export function checkNoteSize(body: string): string {
  if (Buffer.byteLength(body, "utf8") > NOTE_BODY_MAX_BYTES) {
    throw new HttpError(413, `The note is too long (max ${NOTE_BODY_MAX_BYTES / 1024} KB)`);
  }
  return body;
}

export function parseNoteMarkdown(value: unknown, field: string): string {
  if (typeof value !== "string") throw new HttpError(400, `${field} must be a string`);
  return checkNoteSize(value.replace(/\r\n?/g, "\n"));
}

/** A comment's Markdown: not empty, at most NOTE_COMMENT_MAX_BYTES. */
export function parseNoteCommentBody(value: unknown, field: string): string {
  if (typeof value !== "string") throw new HttpError(400, `${field} must be a string`);
  const body = value.replace(/\r\n?/g, "\n");
  if (!body.trim()) throw new HttpError(400, `${field} can't be empty`);
  if (Buffer.byteLength(body, "utf8") > NOTE_COMMENT_MAX_BYTES) {
    throw new HttpError(413, `The comment is too long (max ${NOTE_COMMENT_MAX_BYTES / 1024} KB)`);
  }
  return body;
}

export function parseNoteEdits(value: unknown): NoteEdit[] {
  if (!Array.isArray(value) || value.length === 0) throw new HttpError(400, "edits must be a non-empty array");
  if (value.length > NOTE_EDITS_MAX) throw new HttpError(400, `At most ${NOTE_EDITS_MAX} edits per request`);
  return value.map((e, i) => {
    if (typeof e !== "object" || e === null) throw new HttpError(400, `edits[${i}] must be an object`);
    const oldText: unknown = Reflect.get(e, "oldText");
    const newText: unknown = Reflect.get(e, "newText");
    if (typeof oldText !== "string" || typeof newText !== "string") {
      throw new HttpError(400, `edits[${i}] needs oldText and newText strings`);
    }
    return { oldText: oldText.replace(/\r\n?/g, "\n"), newText: newText.replace(/\r\n?/g, "\n") };
  });
}

export function parseOptionalId(value: unknown, field: string): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0)
    throw new HttpError(400, `${field} must be an id or null`);
  return value;
}

export function parseTag(value: unknown): string {
  if (typeof value !== "string") throw new HttpError(400, "Tag must be text");
  const label = cleanTag(value);
  if (!label || label.length > TAG_MAX_LENGTH || /\p{Cc}/u.test(label)) {
    throw new HttpError(400, `Tag must be 1–${TAG_MAX_LENGTH} characters`);
  }
  return label;
}

export function parseTags(input: unknown): string[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > TAG_LIMIT) throw new HttpError(400, "Invalid tags");
  return uniqueTags(input.map(parseTag));
}
