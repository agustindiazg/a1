import { useState } from "react";
import { toast } from "@/components/ui/toaster";
import { t, type I18nKey } from "./i18n.ts";
import { stepOf, undoable, type BoardStep } from "./image-board.ts";
import { moveImages, tidyImages } from "./image-positions.ts";
import { actions, getState } from "./store.ts";
import type { BoardPosition, BoardResult, SavedImage } from "../../../shared/images.ts";

type History = { done: BoardStep[]; undone: BoardStep[] };

const positionsOf = (images: readonly SavedImage[], ids: ReadonlySet<number>): BoardPosition[] =>
  images.filter((image) => ids.has(image.id)).map((image) => ({ id: image.id, ...image.board }));

function failed(key: I18nKey) {
  toast.error(t(key));
  actions.invalidateImages(); // it may be gone, or moved by someone else
}

/** Changes to a board, and going back on them. The history is this visit's. */
export function useBoardEditing(projectId: number | null, images: readonly SavedImage[]) {
  const [history, setHistory] = useState<History>({ done: [], undone: [] });

  const top = Math.max(0, ...images.map((image) => image.board.z));

  async function record(request: Promise<BoardResult | null>) {
    // Kept from now, in the order things were done; where images were and are comes with the answer.
    const step: BoardStep = { before: [], after: [] };
    setHistory(({ done }) => ({ done: [...done, step], undone: [] }));
    const result = await request;
    if (result === null) failed("canvas.moveError");
    const { positions: after, previous: before } = result ?? { positions: [], previous: [] };
    setHistory((old) => ({
      ...old,
      done: old.done.flatMap((other) => other !== step ? [other] : after.length === 0 ? [] : [Object.assign(step, { before, after })]),
    }));
    return after.length > 0;
  }

  function moveBy(ids: ReadonlySet<number>, by: { x: number; y: number }) {
    const before = positionsOf(images, ids);
    const [x, y] = [Math.round(by.x), Math.round(by.y)];
    if (before.length === 0 || (x === 0 && y === 0)) return;
    // From the lowest to the highest, so they keep the order they had among them.
    const moves = before.toSorted((a, b) => a.z - b.z).map((position) => ({ id: position.id, x: position.x + x, y: position.y + y }));
    void record(moveImages(projectId, moves, top));
  }

  /** All of them, or only `ids`. */
  async function tidy(ids: ReadonlySet<number> | null) {
    if (images.length === 0) return false;
    const tidied = await record(tidyImages(projectId, ids ? [...ids] : images.map((image) => image.id), ids === null));
    const others = projectId !== null && (getState().projects.get(projectId)?.members.length ?? 0) > 1;
    if (tidied && others) toast.info(t("canvas.tidied"));
    return tidied;
  }

  async function travel(from: "done" | "undone") {
    const step = history[from].at(-1);
    if (!step || step.after.length === 0) return;
    const [was, target] = from === "done" ? [step.after, step.before] : [step.before, step.after];
    const moves = undoable(was, target, images);
    const to = from === "done" ? "undone" : "done";
    const moved = stepOf(step, moves);
    setHistory((old) => ({ ...old, [from]: old[from].filter((other) => other !== step), [to]: moves.length > 0 ? [...old[to], moved] : old[to] }));
    if (moves.length < target.length) toast.info(t("canvas.movedByOthers"));
    if (moves.length === 0 || (await moveImages(projectId, moves, top)) !== null) return;
    failed("canvas.moveError");
    // It can be tried again, unless something else was done meanwhile.
    setHistory((old) => old[to].includes(moved) ? { ...old, [to]: old[to].filter((other) => other !== moved), [from]: [...old[from], moved] } : old);
  }

  return {
    moveBy, tidy,
    // The last one can be, once it's answered.
    canUndo: Boolean(history.done.at(-1)?.after.length),
    canRedo: history.undone.length > 0,
    undo: () => void travel("done"),
    redo: () => void travel("undone"),
  };
}
