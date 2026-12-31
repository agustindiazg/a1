import { useState } from "react";
import { toast } from "@/components/ui/toaster";
import { t, type I18nKey } from "./i18n.ts";
import { undoable, type BoardStep } from "./image-board.ts";
import { moveImages, tidyImages } from "./image-positions.ts";
import { actions, getState } from "./store.ts";
import type { BoardPosition, SavedImage } from "../../../shared/images.ts";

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

  async function record(before: BoardPosition[], request: Promise<BoardPosition[] | null>) {
    // Kept from now, in the order things were done; what it left comes with the answer.
    const step: BoardStep = { before, after: [] };
    setHistory(({ done }) => ({ done: [...done, step], undone: [] }));
    const after = await request;
    if (after === null) failed("canvas.moveError");
    setHistory((old) => ({
      ...old,
      done: old.done.flatMap((other) => other !== step ? [other] : after === null ? [] : [Object.assign(step, { after })]),
    }));
    return after !== null;
  }

  function moveBy(ids: ReadonlySet<number>, by: { x: number; y: number }) {
    const before = positionsOf(images, ids);
    const [x, y] = [Math.round(by.x), Math.round(by.y)];
    if (before.length === 0 || (x === 0 && y === 0)) return;
    // From the lowest to the highest, so they keep the order they had among them.
    const moves = before.toSorted((a, b) => a.z - b.z).map((position) => ({ id: position.id, x: position.x + x, y: position.y + y }));
    void record(before, moveImages(projectId, moves));
  }

  /** All of them, or only `ids`. */
  async function tidy(ids: ReadonlySet<number> | null) {
    const before = positionsOf(images, ids ?? new Set(images.map((image) => image.id)));
    const tidied = await record(before, tidyImages(projectId, ids && [...ids]));
    const others = projectId !== null && (getState().projects.get(projectId)?.members.length ?? 0) > 1;
    if (tidied && others) toast.info(t("canvas.tidied"));
    return tidied;
  }

  async function travel(from: "done" | "undone") {
    const step = history[from].at(-1);
    if (!step || step.after.length === 0) return;
    const [was, target] = from === "done" ? [step.after, step.before] : [step.before, step.after];
    const moves = undoable(was, target, images);
    setHistory(({ done, undone }) => from === "done"
      ? { done: done.slice(0, -1), undone: [...undone, step] }
      : { done: [...done, step], undone: undone.slice(0, -1) });
    if (moves.length < target.length) toast.info(t("canvas.movedByOthers"));
    if (moves.length > 0 && (await moveImages(projectId, moves)) === null) failed("canvas.moveError");
  }

  return {
    moveBy, tidy,
    canUndo: history.done.length > 0,
    canRedo: history.undone.length > 0,
    undo: () => void travel("done"),
    redo: () => void travel("undone"),
  };
}
