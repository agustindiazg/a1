// Checkbox lines ("- [ ] Title 📅 2026-12-05 ^t123") and link lines ("- 🔗 [Title](https://…) ^l45")
// in notes: parsing shared by the server, which keeps them in step with real tasks and saved links,
// and the web editor, which hides the ids while you type.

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

export const TASK_LINE = /^(\s*)([-*+])[ \t]+\[([ xX])\][ \t]+(.*)$/;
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


// ---------- link lines: "- 🔗 [Title](https://…) ^l45" ----------

/**
 * A `🔗` bullet in a note is a real saved link (the ones in Links). Its hidden id (`^l45`) ties it
 * to the link; a line without one becomes a new link when the note is saved. Three spellings are
 * understood: `- 🔗 [Title](https://…)`, `- 🔗 <https://…>` and `- 🔗 https://…` (titled after the
 * site). Anything else after the 🔗 (other text, other schemes) is left alone as ordinary Markdown.
 */
export type LinkLine = {
  /** Line number (0-based) in the body. */
  index: number;
  indent: string;
  bullet: string;
  /** null when the line is a bare URL. */
  title: string | null;
  url: string;
  id: number | null;
};

export const LINK_LINE = /^(\s*)([-*+])[ \t]+🔗\uFE0F?[ \t]*(.*)$/u;
const TRAILING_LINK_ID = /[ \t]*\^l(\d+)[ \t]*$/;
const MD_LINK = /^\[(.*)\]\((.+)\)$/;
const HTTP_URL = /^https?:\/\/\S+$/i;

function unescapeTitle(s: string): string {
  return s.replace(/\\([\\[\]])/g, "$1");
}

export function parseLinkLines(body: string): LinkLine[] {
  const found: LinkLine[] = [];
  scanLines(body).forEach(({ line, inFence }, index) => {
    if (inFence) return;
    const m = LINK_LINE.exec(line);
    if (!m) return;
    let rest = m[3]!;
    let id: number | null = null;
    const idM = TRAILING_LINK_ID.exec(rest);
    if (idM) {
      id = Number(idM[1]);
      rest = rest.slice(0, idM.index);
    }
    rest = rest.trim();
    let title: string | null = null;
    let url = rest;
    const md = MD_LINK.exec(rest);
    if (md) {
      title = unescapeTitle(md[1]!).trim() || null;
      url = md[2]!.trim();
    }
    if (url.startsWith("<") && url.endsWith(">")) url = url.slice(1, -1).trim();
    if (!HTTP_URL.test(url)) return;
    found.push({ index, indent: m[1]!, bullet: m[2]!, title, url, id });
  });
  return found;
}

export function renderLinkLine(l: { indent: string; bullet: string; title: string; url: string; id: number }): string {
  const title = l.title.replace(/[\\[\]]/g, "\\$&").replace(/\s+/g, " ");
  const url = /[\s()<>]/.test(l.url) ? `<${l.url}>` : l.url;
  return `${l.indent}${l.bullet} 🔗 [${title}](${url}) ^l${l.id}`;
}

// ---------- other web addresses in the text ----------

/**
 * A URL as saved links store it (the URL parser's form: "https://Example.com" → "https://example.com/"),
 * or null if it isn't an http(s) URL without credentials. Compare addresses by this, never as typed.
 */
export function canonicalUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return null;
  return url.href.length > 4096 ? null : url.href;
}

/** A web address written in a note's text (not on a 🔗 line), with the words it was linked from, if any. */
export type TextUrl = { url: string; title: string | null };

// A link's address may hold one level of parentheses: [Foo](https://en.wikipedia.org/wiki/Foo_(bar)).
const INLINE_LINK = /(!?)\[([^[\]\n]*)\]\((?:<(https?:\/\/[^\s<>]+)>|(https?:\/\/(?:[^\s()]|\([^\s()]*\))+))(?:[ \t]+"[^"\n]*")?\)/gi;
const AUTOLINK = /<(https?:\/\/[^\s<>]+)>/gi;
const BARE_URL = /https?:\/\/[^\s<>"`]+/gi;
const CODE_SPAN = /`[^`\n]*`/g;

/** A bare URL ends before the punctuation around it ("see https://a.dev/x." or "(https://a.dev)"). */
function trimBareUrl(url: string): string {
  const punctuation = ".,;:!?'\"*_~";
  let end = url.length;
  const trim = () => {
    while (end > 0 && punctuation.includes(url.charAt(end - 1))) end--;
  };
  trim();
  let open = 0;
  let close = 0;
  for (let i = 0; i < end; i++) {
    if (url[i] === "(") open++;
    else if (url[i] === ")") close++;
  }
  // One pass from the end: an unmatched ")" closes the text around the URL.
  while (end > 0 && url[end - 1] === ")" && open < close) {
    end--;
    close--;
    trim();
  }
  return url.slice(0, end);
}

type Found = { at: number; url: string; title: string | null };

/** The addresses in one line, by position. Each match is blanked out (same length) before the next kind is looked for. */
function lineUrls(line: string): Found[] {
  const found: Found[] = [];
  const blank = (m: string) => " ".repeat(m.length);
  const rest = line
    .replace(CODE_SPAN, blank)
    .replace(INLINE_LINK, (m, ...[image, title, bracketed, plain, at]: (string | number | undefined)[]) => {
      if (!image) found.push({ at: Number(at), url: String(bracketed ?? plain ?? ""), title: unescapeTitle(String(title ?? "")).trim() || null });
      return blank(m);
    })
    .replace(AUTOLINK, (m, url: string, at: number) => {
      found.push({ at, url, title: null });
      return blank(m);
    });
  for (const m of rest.matchAll(BARE_URL)) found.push({ at: m.index, url: trimBareUrl(m[0]), title: null });
  return found.sort((a, b) => a.at - b.at);
}

/**
 * The http(s) addresses in a note's text outside its 🔗 lines and code: Markdown links
 * (`[words](https://…)`, not images), `<https://…>` and bare URLs. Each address once (as `canonicalUrl`
 * gives it), in order of first appearance.
 */
export function parseTextUrls(body: string): TextUrl[] {
  const linkLines = new Set(parseLinkLines(body).map((l) => l.index));
  const found = new Map<string, TextUrl>();
  scanLines(body).forEach(({ line, inFence }, index) => {
    if (inFence || linkLines.has(index)) return;
    for (const { url: raw, title } of lineUrls(line)) {
      const url = canonicalUrl(raw);
      if (!url) continue;
      const seen = found.get(url);
      if (!seen) found.set(url, { url, title });
      else if (!seen.title && title) seen.title = title;
    }
  });
  return [...found.values()];
}

// ---------- comment anchors: "## Deploy ^c12" ----------

/**
 * A comment is kept beside a note, out of its text, and anchored to one line by a hidden id at the
 * end of it (`^c12`): any line with text outside code blocks, except checkbox and 🔗 lines (their
 * own ids end those). On a heading it stands for the whole section. One comment per line. A comment
 * whose id is on no line is "loose": it stays with the note until someone anchors or deletes it.
 */
export type CommentAnchor = {
  /** Line number (0-based) in the body. */
  index: number;
  id: number;
  /** The line without its id. */
  text: string;
};

const TRAILING_COMMENT_ID = /[ \t]+\^c(\d+)[ \t]*$/;

/** Whether a line (without any comment id) may carry one: text, and neither a checkbox nor a 🔗 line. */
function takesComment(line: string): boolean {
  return line.trim().length > 0 && !TASK_LINE.test(line) && !LINK_LINE.test(line);
}

/** The line without a trailing comment id, and that id (null when it has none). */
export function splitCommentId(line: string): { text: string; id: number | null } {
  const m = TRAILING_COMMENT_ID.exec(line);
  return m ? { text: line.slice(0, m.index), id: Number(m[1]) } : { text: line, id: null };
}

/** The lines that carry a comment id, in order. Ids on lines that can't take one are left out. */
export function parseCommentAnchors(body: string): CommentAnchor[] {
  const found: CommentAnchor[] = [];
  scanLines(body).forEach(({ line, inFence }, index) => {
    if (inFence) return;
    const { text, id } = splitCommentId(line);
    if (id !== null && takesComment(text)) found.push({ index, id, text });
  });
  return found;
}

/**
 * The body with comment ids only where they belong: `keep(id)` says which ids are this note's
 * comments, and each one anchors a single line (the first). Other ids, including any on checkbox
 * and 🔗 lines (where they would hide the task or link id), are removed. Code blocks are left alone.
 */
export function keepCommentIds(body: string, keep: (id: number) => boolean): string {
  const seen = new Set<number>();
  return scanLines(body)
    .map(({ line, inFence }) => {
      if (inFence) return line;
      const { text, id } = splitCommentId(line);
      if (id === null) return line;
      if (!takesComment(text) || !keep(id) || seen.has(id)) return text;
      seen.add(id);
      return line;
    })
    .join("\n");
}

/** Puts comment `id` at the end of line `index` (which must be able to take one and have none). */
export function withCommentId(body: string, index: number, id: number): string {
  return body
    .split("\n")
    .map((line, i) => (i === index ? `${line.replace(/[ \t]+$/, "")} ^c${id}` : line))
    .join("\n");
}

/** The lines that can take a comment and have none yet, by line number. */
export function commentableLines(body: string): { index: number; text: string }[] {
  return scanLines(body).flatMap(({ line, inFence }, index) => {
    if (inFence) return [];
    const { text, id } = splitCommentId(line);
    return id === null && takesComment(text) ? [{ index, text }] : [];
  });
}

// ---------- ids kept out of sight while editing ----------

/** The hidden id at the end of a task line (`t123`), a link line (`l45`) or a commented line (`c12`), without its caret. */
export type LineId = `t${number}` | `l${number}` | `c${number}`;

/**
 * Splits a body into the text people edit (ids removed) and the id of each line (`t123` for a
 * task, `l45` for a link, `c12` for a comment), so an editor can keep ids out of sight and put them
 * back with `withLineIds`.
 */
export function withoutLineIds(body: string): { text: string; ids: (LineId | null)[] } {
  const lines = body.split("\n");
  const ids: (LineId | null)[] = lines.map(() => null);
  const found: { index: number; id: LineId }[] = [
    ...parseTaskLines(body).flatMap((l) => (l.id === null ? [] : [{ index: l.index, id: `t${l.id}` as LineId }])),
    ...parseLinkLines(body).flatMap((l) => (l.id === null ? [] : [{ index: l.index, id: `l${l.id}` as LineId }])),
    ...parseCommentAnchors(body).map((a) => ({ index: a.index, id: `c${a.id}` as LineId })),
  ];
  for (const { index, id } of found) {
    ids[index] = id;
    const text = lines[index]!;
    const at = text.lastIndexOf(`^${id}`);
    let from = at;
    while (from > 0 && (text[from - 1] === " " || text[from - 1] === "\t")) from--;
    lines[index] = text.slice(0, from) + text.slice(at + id.length + 1);
  }
  return { text: lines.join("\n"), ids };
}

/**
 * Puts ids back at the end of the lines they belong to (task ids on checkbox lines, link ids on 🔗
 * lines, comment ids on any other line with text; others are dropped).
 */
export function withLineIds(text: string, ids: readonly (LineId | null)[]): string {
  const lines = text.split("\n");
  const taskLines = new Set(parseTaskLines(text).map((l) => l.index));
  const linkLines = new Set(parseLinkLines(text).map((l) => l.index));
  const commentLines = new Set(commentableLines(text).map((l) => l.index));
  const linesFor = (id: LineId) => {
    if (id.startsWith("t")) return taskLines;
    return id.startsWith("l") ? linkLines : commentLines;
  };
  const used = new Set<LineId>();
  return lines
    .map((line, i) => {
      const id = ids[i] ?? null;
      if (id === null || used.has(id)) return line;
      if (!linesFor(id).has(i)) return line;
      used.add(id);
      return `${line.replace(/[ \t]+$/, "")} ^${id}`;
    })
    .join("\n");
}
