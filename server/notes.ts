// Pure text operations on note bodies (Markdown). No database or HTTP here, so they're easy to test
// and shared by the REST routes and the MCP tools.

import type { NoteEdit } from "../shared/types.ts";

/** A body operation that can't be applied as asked. The message is meant for people and agents alike. */
export class NoteOpError extends Error {}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + needle.length)) count++;
  return count;
}

/**
 * Applies text replacements in order, all or nothing. Each `oldText` must appear exactly once in the
 * body as it is at that step, so an edit can never land somewhere the author didn't mean.
 */
export function applyEdits(body: string, edits: readonly NoteEdit[]): string {
  let next = body;
  edits.forEach((edit, i) => {
    const label = edits.length > 1 ? `Edit ${i + 1}: ` : "";
    if (edit.oldText.length === 0) throw new NoteOpError(`${label}oldText can't be empty`);
    const count = countOccurrences(next, edit.oldText);
    if (count === 0) throw new NoteOpError(`${label}oldText was not found in the note. Read the note again and copy the text exactly.`);
    if (count > 1) {
      throw new NoteOpError(`${label}oldText appears ${count} times in the note. Include more surrounding text so it matches exactly once.`);
    }
    const at = next.indexOf(edit.oldText);
    next = next.slice(0, at) + edit.newText + next.slice(at + edit.oldText.length);
  });
  return next;
}

const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t#]*$/;

function normalizeHeading(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Lines inside fenced code blocks aren't headings. */
function headingLines(lines: string[]): { index: number; level: number; text: string }[] {
  const found: { index: number; level: number; text: string }[] = [];
  let fence: string | null = null;
  lines.forEach((line, index) => {
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]![0]!;
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
      return;
    }
    if (fence !== null) return;
    const m = HEADING.exec(line);
    if (m) found.push({ index, level: m[1]!.length, text: m[2]! });
  });
  return found;
}

/** Joins two Markdown chunks with exactly one blank line between them. */
function joinBlocks(before: string, addition: string, after = ""): string {
  const head = before.replace(/\s+$/, "");
  const middle = addition.replace(/^\n+/, "").replace(/\s+$/, "");
  const tail = after.replace(/^\n+/, "");
  const parts = [head, middle].filter((p) => p.length > 0).join("\n\n");
  return tail.length > 0 ? `${parts}\n\n${tail}` : `${parts}\n`;
}

/**
 * Adds Markdown at the end of the body, or at the end of the section under `afterHeading`
 * (before the next heading of the same or a higher level). The heading must exist exactly once.
 */
export function appendMarkdown(body: string, markdown: string, afterHeading?: string): string {
  if (markdown.trim().length === 0) throw new NoteOpError("Nothing to append");
  if (afterHeading === undefined) return joinBlocks(body, markdown);
  const wanted = normalizeHeading(afterHeading.replace(/^#+\s*/, ""));
  const lines = body.split("\n");
  const headings = headingLines(lines);
  const matches = headings.filter((h) => normalizeHeading(h.text) === wanted);
  if (matches.length === 0) throw new NoteOpError(`Heading "${afterHeading}" was not found in the note`);
  if (matches.length > 1) throw new NoteOpError(`Heading "${afterHeading}" appears ${matches.length} times in the note`);
  const target = matches[0]!;
  const next = headings.find((h) => h.index > target.index && h.level <= target.level);
  const cut = next ? next.index : lines.length;
  return joinBlocks(lines.slice(0, cut).join("\n"), markdown, lines.slice(cut).join("\n"));
}

/** Task ids hidden in task lines (`^t123`) never show in excerpts or snippets. */
const TASK_ID_MARK = /\s\^t\d+\b/g;

/** The first words of the body as plain text, for lists. */
export function excerptOf(body: string, max = 160): string {
  const plain = body
    .replace(TASK_ID_MARK, "")
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/gm, "")
    .replace(/^\s*>?\s*\[![A-Za-z]+\]\s*/gm, "")
    .replace(/[*_~`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Removes the hidden task ids from a search snippet. */
export function cleanSnippet(snippet: string): string {
  return snippet.replace(TASK_ID_MARK, "").replace(/\s+/g, " ").trim();
}

/**
 * Turns what someone typed into an FTS5 query: every word must appear, the last one as a prefix
 * (so results show up while typing). Returns null when nothing searchable is left.
 */
export function ftsQuery(input: string): string | null {
  const words = input
    .normalize("NFC")
    .split(/[\s"'`()*:^{}[\]+\-|,.;!?¿¡]+/)
    .filter((w) => w.length > 0)
    .slice(0, 12);
  if (words.length === 0) return null;
  return words.map((w, i) => `"${w}"${i === words.length - 1 ? "*" : ""}`).join(" ");
}

// ---------- task lines: "- [ ] Title 📅 2026-12-05 ^t123" ----------

/**
 * A checkbox line in a note is a real task. Its hidden id (`^t123`) ties it to the task; a line
 * without one becomes a new task when the note is saved. `📅 YYYY-MM-DD` is the due date.
 * `@username` is read only when the line creates a task (it assigns it and is then dropped), because
 * usernames can change and a stale one in the text would silently unassign the task later.
 */
export type TaskLine = {
  /** Line number (0-based) in the body. */
  index: number;
  indent: string;
  bullet: string;
  done: boolean;
  title: string;
  dueDate: string | null;
  assignee: string | null;
  id: number | null;
};

const TASK_LINE = /^(\s*)([-*+])[ \t]+\[([ xX])\][ \t]+(.*)$/;
const TRAILING_ID = /[ \t]*\^t(\d+)[ \t]*$/;
const TRAILING_DUE = /[ \t]+📅[ \t]*(\d{4}-\d{2}-\d{2})[ \t]*$/;
const TRAILING_ASSIGNEE = /[ \t]+@([A-Za-z0-9_.-]+)[ \t]*$/;

function isCalendarDate(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Lines of the body with whether each one is inside a fenced code block. */
function scanLines(body: string): { line: string; inFence: boolean }[] {
  let fence: string | null = null;
  return body.split("\n").map((line) => {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (m) {
      const marker = m[1]![0]!;
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
      return { line, inFence: true };
    }
    return { line, inFence: fence !== null };
  });
}

export function parseTaskLines(body: string): TaskLine[] {
  const found: TaskLine[] = [];
  scanLines(body).forEach(({ line, inFence }, index) => {
    if (inFence) return;
    const m = TASK_LINE.exec(line);
    if (!m) return;
    let rest = m[4]!;
    let id: number | null = null;
    let dueDate: string | null = null;
    let assignee: string | null = null;
    // The trailing markers may come in any order.
    for (let i = 0; i < 3; i++) {
      const idM: RegExpExecArray | null = id === null ? TRAILING_ID.exec(rest) : null;
      if (idM) {
        id = Number(idM[1]);
        rest = rest.slice(0, idM.index);
        continue;
      }
      const dueM: RegExpExecArray | null = dueDate === null ? TRAILING_DUE.exec(rest) : null;
      if (dueM && isCalendarDate(dueM[1]!)) {
        dueDate = dueM[1]!;
        rest = rest.slice(0, dueM.index);
        continue;
      }
      const whoM: RegExpExecArray | null = assignee === null ? TRAILING_ASSIGNEE.exec(rest) : null;
      if (whoM) {
        assignee = whoM[1]!;
        rest = rest.slice(0, whoM.index);
        continue;
      }
      break;
    }
    const title = rest.trim();
    if (!title) return;
    found.push({ index, indent: m[1]!, bullet: m[2]!, done: m[3] !== " ", title, dueDate, assignee, id });
  });
  return found;
}

export function renderTaskLine(l: { indent: string; bullet: string; done: boolean; title: string; dueDate: string | null; id: number }): string {
  return `${l.indent}${l.bullet} [${l.done ? "x" : " "}] ${l.title}${l.dueDate ? ` 📅 ${l.dueDate}` : ""} ^t${l.id}`;
}

/**
 * Rewrites lines by number (`null` removes the line), inserts lines after given line numbers
 * (-1 = at the very start), and appends lines at the end. Line numbers refer to the original body.
 */
export function rewriteLines(
  body: string,
  changes: ReadonlyMap<number, string | null>,
  insertAfter: ReadonlyMap<number, string[]> = new Map(),
  append: readonly string[] = [],
): string {
  const lines = body.split("\n");
  const out: string[] = [...(insertAfter.get(-1) ?? [])];
  lines.forEach((line, i) => {
    const change = changes.get(i);
    if (change === undefined) out.push(line);
    else if (change !== null) out.push(change);
    out.push(...(insertAfter.get(i) ?? []));
  });
  if (append.length > 0) {
    while (out.length > 0 && out[out.length - 1]!.trim() === "") out.pop();
    if (out.length > 0 && !TASK_LINE.test(out[out.length - 1]!)) out.push("");
    out.push(...append, "");
  }
  return out.join("\n");
}
