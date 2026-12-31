// What you did on a board during this visit, to go back on it (Apple: BoardHistory). Pure: no DOM, no store.
import { stepOf, undoable, type BoardStep } from "./image-board.ts";
import type { BoardPosition, SavedImage } from "../../../shared/images.ts";

/** Steps go up in `id` in `done`, and down in `undone`: the last one is the next to undo or redo. */
export type History = { done: BoardStep[]; undone: BoardStep[] };
type Side = keyof History;
/** Undoing (from "done") or redoing (from "undone") what could be: `moves` leaves out what somebody moved since. */
export type Travel = { from: Side; step: BoardStep; moves: BoardPosition[]; skipped: boolean; newest: number };

const other = (side: Side): Side => (side === "done" ? "undone" : "done");
const newestOf = (history: History) => Math.max(0, ...[...history.done, ...history.undone].map((step) => step.id));
const without = (steps: BoardStep[], step: BoardStep) => steps.filter((one) => one !== step);

/** Null if there's nothing to undo or redo, or its request hasn't been answered. */
export function travel(history: History, from: Side, images: readonly SavedImage[]): { history: History; travel: Travel } | null {
  const step = history[from].at(-1);
  if (!step || step.after.length === 0) return null;
  const [was, target] = from === "done" ? [step.after, step.before] : [step.before, step.after];
  const moves = undoable(was, target, images);
  const moved = stepOf(step, moves);
  const to = other(from);
  return {
    history: { ...history, [from]: without(history[from], step), [to]: moves.length > 0 ? [...history[to], moved] : history[to] },
    travel: { from, step: moved, moves, skipped: moves.length < target.length, newest: newestOf(history) },
  };
}

/** The server didn't take it: it can be tried again, unless something else was done meanwhile. */
export function refused(history: History, { from, step, newest }: Travel): History {
  const to = other(from);
  if (!history[to].includes(step)) return history;
  const rest = { ...history, [to]: without(history[to], step) };
  if (from === "undone" && newestOf(history) > newest) return rest;
  const back = [...rest[from], step].sort((a, b) => (from === "done" ? a.id - b.id : b.id - a.id));
  return { ...rest, [from]: back };
}
