// Where each image sits on its project's Canvas (or on a person's, for their private ones). The server finds the
// place for new images and tidies the board, so the web and Apple apps don't each keep the same algorithm.
import { BOARD_LAYER_MAX, BOARD_LIMIT, BOARD_WIDTH, boardSize, type BoardPosition } from "../shared/images.ts";
import { all, db, one, tx } from "./db.ts";

const GAP = 14;
const STEP = BOARD_WIDTH + GAP;
/** How far a new image looks to the right for a free place, on a board that's narrower or much wider. */
const MIN_COLUMNS = 4;
const MAX_COLUMNS = 40;

type Place = { project_id: number | null; owner_id: number | null };
/** `board_z` is 0 until the image has a place. */
export type BoardRow = Place & {
  id: number;
  width: number;
  height: number;
  board_x: number;
  board_y: number;
  board_z: number;
};
type Box = { x: number; y: number; width: number; height: number };

const q = {
  on: db.prepare(`
    SELECT id, project_id, owner_id, width, height, board_x, board_y, board_z FROM images
    WHERE ready = 1 AND deleted_at IS NULL AND project_id IS ? AND owner_id IS ? ORDER BY created_at DESC, id DESC`),
  top: db.prepare("SELECT COALESCE(MAX(board_z), 0) AS z FROM images WHERE project_id IS ? AND owner_id IS ?"),
  put: db.prepare("UPDATE images SET board_x = ?, board_y = ?, board_z = ? WHERE id = ?"),
  waiting: db.prepare("SELECT DISTINCT project_id, owner_id FROM images WHERE ready = 1 AND deleted_at IS NULL AND board_z = 0"),
};

const boxOf = (row: BoardRow): Box => ({ x: row.board_x, y: row.board_y, ...boardSize(row) });

/** The images on a board, newest first. */
export const boardRows = (place: Place): BoardRow[] => all<BoardRow>(q.on, place.project_id, place.owner_id);

export const topOf = (place: Place): number => one<{ z: number }>(q.top, place.project_id, place.owner_id)?.z ?? 0;

export function putOnBoard({ id, x, y, z }: BoardPosition): void {
  q.put.run(x, y, z, id);
}

/** Even columns, each image in the shortest one, so tall ones leave no holes. */
export function inColumns<T extends { width: number; height: number }>(
  images: readonly T[],
  from: { x: number; y: number },
): { image: T; x: number; y: number }[] {
  // About as wide as a window: images are around 200 tall.
  const columns = Math.max(1, Math.min(images.length, Math.max(3, Math.ceil(Math.sqrt(images.length * 1.15)))));
  const ends = Array.from({ length: columns }, () => 0);
  const placed = images.map((image) => {
    const y = Math.min(...ends);
    const column = ends.indexOf(y);
    ends[column] = y + boardSize(image).height + GAP;
    return { image, x: column * STEP, y: Math.round(y) };
  });
  // At the far edge of the board they start earlier, to fit.
  const left = Math.min(from.x, BOARD_LIMIT - columns * STEP);
  const top = Math.min(from.y, BOARD_LIMIT - Math.ceil(Math.max(...ends)));
  return placed.map(({ image, x, y }) => ({ image, x: left + x, y: top + y }));
}

/** The first place, from the top left, where an image fits without covering others. */
function freeSpot(taken: readonly Box[], size: { width: number; height: number }): { x: number; y: number } {
  if (taken.length === 0) return { x: 0, y: 0 };
  const left = Math.min(...taken.map((box) => box.x));
  const right = Math.max(...taken.map((box) => box.x + box.width));
  const columns = Math.min(MAX_COLUMNS, Math.max(MIN_COLUMNS, Math.floor((right - left + GAP) / STEP)));
  const top = Math.min(...taken.map((box) => box.y));
  const rows = [...new Set([top, ...taken.map((box) => Math.ceil(box.y + box.height + GAP))])].sort((a, b) => a - b);
  const free = (x: number, y: number) =>
    !taken.some(
      (box) =>
        x < box.x + box.width + GAP && box.x < x + size.width + GAP && y < box.y + box.height + GAP && box.y < y + size.height + GAP,
    );
  for (const y of rows) {
    for (let column = 0; column < columns; column++) {
      const x = left + column * STEP;
      if (x <= BOARD_LIMIT && y <= BOARD_LIMIT && free(x, y)) return { x, y };
    }
  }
  // Nothing is below the last row, unless that's off the board; nothing is above the first one either.
  return { x: left, y: Math.floor(top - GAP - size.height) };
}

/** Gives an image that just arrived (saved, or moved from elsewhere) its place, above the others. */
export function placeOnBoard(row: BoardRow): void {
  const taken = boardRows(row).filter((other) => other.id !== row.id && other.board_z > 0);
  const { x, y } = freeSpot(taken.map(boxOf), boardSize(row));
  putOnBoard({ id: row.id, x, y, z: Math.min(topOf(row) + 1, BOARD_LAYER_MAX) });
}

/** Where the board's top left image starts. */
export function cornerOf(rows: readonly BoardRow[]): { x: number; y: number } {
  const placed = rows.filter((row) => row.board_z > 0);
  if (placed.length === 0) return { x: 0, y: 0 };
  return { x: Math.min(...placed.map((row) => row.board_x)), y: Math.min(...placed.map((row) => row.board_y)) };
}

/** Images from before the Canvas start tidy, newest first. Runs as the server starts. */
export function placeWaitingImages(): void {
  tx(() => {
    for (const place of all<Place>(q.waiting)) {
      const rows = boardRows(place);
      const waiting = rows.filter((row) => row.board_z === 0);
      if (waiting.length < rows.length) {
        waiting.forEach(placeOnBoard);
        continue;
      }
      inColumns(rows, { x: 0, y: 0 }).forEach(({ image, x, y }, i) => putOnBoard({ id: image.id, x, y, z: rows.length - i }));
    }
  });
}
