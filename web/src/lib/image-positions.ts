// Where images are on the Canvas, ahead of the list from GET /api/images: moves made here show at once, and other
// people's arrive live. Each new list replaces what was known before it was asked for.
import { api } from "./api.ts";
import type { BoardChange, BoardPosition, SavedImage } from "../../../shared/images.ts";

type Known = { position: BoardPosition; since: number };

let known: ReadonlyMap<number, Known> = new Map();
/** Goes up with every change and every request, to tell which came first. */
let clock = 0;
/** Moves on their way, per image: until they're answered, what arrives live is older than what you see. */
const sending = new Map<number, number>();
const listeners = new Set<() => void>();
/** One request at a time, so they arrive in order. */
let lastRequest: Promise<unknown> = Promise.resolve();

function show(positions: readonly BoardPosition[]): void {
  const next = new Map(known);
  clock++;
  for (const position of positions) next.set(position.id, { position, since: clock });
  publish(next);
}

function publish(next: ReadonlyMap<number, Known>): void {
  known = next;
  for (const listener of listeners) listener();
}

export function subscribePositions(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const knownPositions = () => known;

export function withPositions(images: readonly SavedImage[], positions: ReadonlyMap<number, Known>): SavedImage[] {
  return images.map((image) => {
    const position = positions.get(image.id)?.position;
    return position ? { ...image, board: { x: position.x, y: position.y, z: position.z } } : image;
  });
}

/** Call before asking for the images; pass what it returns to `imagesLoaded` with the answer. */
export const askingForImages = () => ++clock;

export function imagesLoaded(asked: number): void {
  const kept = [...known].filter(([id, { since }]) => since > asked || sending.has(id));
  if (kept.length < known.size) publish(new Map(kept));
}

/** An `image-board` event. */
export function positionsArrived({ positions }: BoardChange): void {
  show(positions.filter(({ id }) => !sending.has(id)));
}

function sendPositions(ids: readonly number[], request: () => Promise<BoardChange>): Promise<BoardPosition[] | null> {
  for (const id of ids) sending.set(id, (sending.get(id) ?? 0) + 1);
  const settle = () => {
    for (const id of ids) {
      const left = (sending.get(id) ?? 1) - 1;
      if (left > 0) sending.set(id, left);
      else sending.delete(id);
    }
  };
  const answer = lastRequest.then(request).then(
    ({ positions }) => {
      settle();
      show(positions.filter(({ id }) => !sending.has(id)));
      return positions;
    },
    () => {
      settle();
      // Back to where the last list had them; the caller asks for a new one.
      publish(new Map([...known].filter(([id]) => !ids.includes(id) || sending.has(id))));
      return null;
    },
  );
  lastRequest = answer;
  return answer;
}

/** Moves images, showing it at once. Null if the server didn't take it: they go back. */
export function moveImages(projectId: number | null, images: readonly { id: number; x: number; y: number; z?: number }[]): Promise<BoardPosition[] | null> {
  const top = Math.max(0, ...[...known.values()].map(({ position }) => position.z));
  show(images.map((image, i) => ({ id: image.id, x: image.x, y: image.y, z: image.z ?? Math.max(top, 1e9) + i + 1 })));
  return sendPositions(images.map((image) => image.id), () => api<BoardChange>("POST", "/api/image-board/move", { projectId, images }));
}

/** Lines up all the images of a board, or only some. */
export function tidyImages(projectId: number | null, imageIds: readonly number[] | null): Promise<BoardPosition[] | null> {
  return sendPositions(imageIds ?? [], () => api<BoardChange>("POST", "/api/image-board/arrange", { projectId, imageIds }));
}
