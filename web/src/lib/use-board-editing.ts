import { useState } from "react";
import { toast } from "@/components/ui/toaster";
import { t, type I18nKey } from "./i18n.ts";
import { refused, travel, type History } from "./board-history.ts";
import type { BoardStep } from "./image-board.ts";
import { moveImages, tidyImages } from "./image-positions.ts";
import { actions, getState } from "./store.ts";
import type { BoardPosition, BoardResult, SavedImage } from "../../../shared/images.ts";

let lastStep = 0;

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
    const step: BoardStep = { id: ++lastStep, before: [], after: [] };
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

  async function go(from: keyof History) {
    const going = travel(history, from, images);
    if (!going) return;
    const { moves, skipped } = going.travel;
    setHistory(going.history);
    if (skipped) toast.info(t("canvas.movedByOthers"));
    if (moves.length === 0 || (await moveImages(projectId, moves, top)) !== null) return;
    failed("canvas.moveError");
    setHistory((old) => refused(old, going.travel));
  }

  return {
    moveBy, tidy,
    // The last one can be, once it's answered.
    canUndo: Boolean(history.done.at(-1)?.after.length),
    canRedo: history.undone.length > 0,
    undo: () => void go("done"),
    redo: () => void go("undone"),
  };
}
