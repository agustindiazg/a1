// Checkbox lines in notes ("- [ ] Title 📅 2026-12-05 ^t123"): parsing shared by the server, which
// keeps them in step with real tasks, and the web editor, which hides the ids while you type.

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


/**
 * Splits a body into the text people edit (ids removed) and the task id of each line, so an editor
 * can keep ids out of sight and put them back with `withTaskIds`.
 */
export function withoutTaskIds(body: string): { text: string; ids: (number | null)[] } {
  const ids: (number | null)[] = body.split("\n").map(() => null);
  const lines = body.split("\n");
  for (const line of parseTaskLines(body)) {
    if (line.id === null) continue;
    ids[line.index] = line.id;
    const text = lines[line.index]!;
    const at = text.lastIndexOf(`^t${line.id}`);
    let from = at;
    while (from > 0 && (text[from - 1] === " " || text[from - 1] === "\t")) from--;
    lines[line.index] = text.slice(0, from) + text.slice(at + `^t${line.id}`.length);
  }
  return { text: lines.join("\n"), ids };
}

/** Puts task ids back at the end of the checkbox lines they belong to (others are dropped). */
export function withTaskIds(text: string, ids: readonly (number | null)[]): string {
  const lines = text.split("\n");
  const taskLines = new Set(parseTaskLines(text).map((l) => l.index));
  const used = new Set<number>();
  return lines
    .map((line, i) => {
      const id = ids[i] ?? null;
      if (id === null || !taskLines.has(i) || used.has(id)) return line;
      used.add(id);
      return `${line.replace(/[ \t]+$/, "")} ^t${id}`;
    })
    .join("\n");
}
