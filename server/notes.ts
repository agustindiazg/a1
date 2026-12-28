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
    const m = HEADING.exec(splitCommentId(line).text);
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

/** Where an agent anchors a comment: a heading (its section), or the one line containing some text. */
export type CommentAnchorTarget = { heading: string } | { lineText: string };

/**
 * The line (0-based) a comment anchor points at in the body. Like `afterHeading` and `edits`, it
 * must match exactly once, and the line must be able to take a comment and not have one already.
 */
export function commentAnchorLine(body: string, target: CommentAnchorTarget): number {
  const lines = body.split("\n");
  let index: number;
  if ("heading" in target) {
    const wanted = normalizeHeading(target.heading.replace(/^#+\s*/, ""));
    const [match, ...others] = headingLines(lines).filter((h) => normalizeHeading(h.text) === wanted);
    if (!match) throw new NoteOpError(`Heading "${target.heading}" was not found in the note`);
    if (others.length > 0) throw new NoteOpError(`Heading "${target.heading}" appears ${others.length + 1} times in the note`);
    index = match.index;
  } else {
    const needle = target.lineText.trim();
    if (!needle) throw new NoteOpError("lineText can't be empty");
    const visible = withoutLineIds(body).text.split("\n");
    const [match, ...others] = visible.flatMap((line, i) => (line.includes(needle) ? [i] : []));
    if (match === undefined) throw new NoteOpError(`No line contains "${needle}". Read the note again and copy the text exactly.`);
    if (others.length > 0) throw new NoteOpError(`"${needle}" is on ${others.length + 1} lines. Include more of the line so it matches exactly one.`);
    index = match;
  }
  const taken = parseCommentAnchors(body).find((a) => a.index === index);
  if (taken) throw new NoteOpError(`That line already has comment ${taken.id}: change that one (update_note_comment) instead`);
  if (!commentableLines(body).some((l) => l.index === index)) {
    throw new NoteOpError("Comments can't go on checkbox lines, 🔗 lines or inside code blocks: pick a heading or another line");
  }
  return index;
}

/** Ids hidden in task lines (`^t123`), link lines (`^l45`) and commented lines (`^c12`) never show in excerpts or snippets. */
const TASK_ID_MARK = /\s\^[tlc]\d+\b/g;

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

/** Removes the hidden task, link and comment ids from a search snippet. */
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

// ---------- task and link lines (parsing shared with the web editor) ----------

export { canonicalUrl, parseLinkLines, parseTaskLines, renderLinkLine, renderTaskLine, type LinkLine, type TaskLine } from "../shared/note-lines.ts";
import { LINK_LINE, TASK_LINE, commentableLines, parseCommentAnchors, splitCommentId, withoutLineIds } from "../shared/note-lines.ts";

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
    const last = out[out.length - 1];
    if (last !== undefined && !TASK_LINE.test(last) && !LINK_LINE.test(last)) out.push("");
    out.push(...append, "");
  }
  return out.join("\n");
}

export type NoteCreateInput = { projectId: number | null; title: string; icon: string | null; body: string; parentId: number | null };

export type NoteChange = {
  title?: string;
  icon?: string | null;
  body?: string;
  edits?: NoteEdit[];
  append?: { markdown: string; afterHeading?: string };
  baseRevision?: number;
  /** undefined: stays; null: private to the actor; a number: that project. */
  projectId?: number | null;
  parentId?: number | null;
};
