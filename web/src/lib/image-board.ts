// The Canvas's geometry: what's where on the board, and what the screen shows of it. Pure: no DOM, no store.
import { boardSize, type BoardPosition, type SavedImage } from "../../../shared/images.ts";

export type Point = { x: number; y: number };
export type Box = Point & { width: number; height: number };
/** A point of the board is on screen at `point * zoom + { x, y }`. */
export type Camera = Point & { zoom: number };
type Size = { width: number; height: number };

const MIN_ZOOM = 0.08;
const MAX_ZOOM = 2.5;
/** Opening the board never shows images smaller than this, even if it doesn't fit whole (on a phone it rarely would). */
const START_ZOOM = 0.42;
const FIT_ZOOM = 1.2;
const MARGIN = 24;

const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

export const toBoard = (camera: Camera, point: Point): Point => ({
  x: (point.x - camera.x) / camera.zoom,
  y: (point.y - camera.y) / camera.zoom,
});

export const boxOf = (image: SavedImage): Box => ({ x: image.board.x, y: image.board.y, ...boardSize(image) });

/** Zooms keeping what's under `at` in place. */
export function zoomAt(camera: Camera, factor: number, at: Point): Camera {
  const zoom = clampZoom(camera.zoom * factor);
  const board = toBoard(camera, at);
  return { zoom, x: at.x - board.x * zoom, y: at.y - board.y * zoom };
}

function boundsOf(boxes: readonly Box[]): Box {
  if (boxes.length === 0) return { x: 0, y: 0, width: 1, height: 1 };
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));
  return { x, y, width: right - x, height: bottom - y };
}

/** The same camera, or the one that shows the image nearest to its middle if it would show none. */
function notEmpty(camera: Camera, boxes: readonly Box[], screen: Size): Camera {
  const { zoom } = camera;
  const middle = toBoard(camera, { x: screen.width / 2, y: screen.height / 2 });
  // How far each image is from the middle, to its edge.
  const away = (box: Box) => ({
    x: Math.max(0, Math.abs(box.x + box.width / 2 - middle.x) - box.width / 2),
    y: Math.max(0, Math.abs(box.y + box.height / 2 - middle.y) - box.height / 2),
  });
  if (boxes.some((box) => away(box).x * zoom < screen.width / 2 && away(box).y * zoom < screen.height / 2)) return camera;
  const [nearest] = [...boxes].sort((a, b) => Math.hypot(away(a).x, away(a).y) - Math.hypot(away(b).x, away(b).y));
  if (!nearest) return camera;
  return {
    zoom,
    x: screen.width / 2 - (nearest.x + nearest.width / 2) * zoom,
    y: screen.height / 2 - (nearest.y + nearest.height / 2) * zoom,
  };
}

/** Everything, in the middle of the screen. */
export function fitCamera(boxes: readonly Box[], screen: Size): Camera {
  const all = boundsOf(boxes);
  const room = Math.min((screen.width - MARGIN * 2) / all.width, (screen.height - MARGIN * 2) / all.height);
  const zoom = clampZoom(Math.min(FIT_ZOOM, room));
  const camera = {
    zoom,
    x: (screen.width - all.width * zoom) / 2 - all.x * zoom,
    y: (screen.height - all.height * zoom) / 2 - all.y * zoom,
  };
  return notEmpty(camera, boxes, screen); // they may be too far apart
}

/** Where the board opens: everything if it can be seen, or else its top left corner. */
export function startCamera(boxes: readonly Box[], screen: Size): Camera {
  const fit = fitCamera(boxes, screen);
  if (fit.zoom >= START_ZOOM) return fit;
  const all = boundsOf(boxes);
  const start = (from: number, length: number, room: number) =>
    length * START_ZOOM + MARGIN * 2 > room ? MARGIN - from * START_ZOOM : (room - length * START_ZOOM) / 2 - from * START_ZOOM;
  const camera = { zoom: START_ZOOM, x: start(all.x, all.width, screen.width), y: start(all.y, all.height, screen.height) };
  return notEmpty(camera, boxes, screen);
}

/** Moves the least needed to see all of `box`. */
export function revealCamera(camera: Camera, box: Box, screen: Size): Camera {
  const shift = (from: number, length: number, room: number) => {
    if (from < MARGIN) return MARGIN - from;
    const over = from + length + MARGIN - room;
    return over > 0 ? -Math.min(over, from - MARGIN) : 0;
  };
  const { zoom } = camera;
  return {
    zoom,
    x: camera.x + shift(box.x * zoom + camera.x, box.width * zoom, screen.width),
    y: camera.y + shift(box.y * zoom + camera.y, box.height * zoom, screen.height),
  };
}

export function rectBetween(a: Point, b: Point): Box {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

/** The images a rectangle drawn on the board touches. */
export function touchedBy(rect: Box, images: readonly SavedImage[]): number[] {
  return images
    .filter((image) => {
      const box = boxOf(image);
      return (
        box.x < rect.x + rect.width && rect.x < box.x + box.width && box.y < rect.y + rect.height && rect.y < box.y + box.height
      );
    })
    .map((image) => image.id);
}

/** One thing done on the board: where its images were, and where it left them. A later one has a higher `id`. */
export type BoardStep = { id: number; before: BoardPosition[]; after: BoardPosition[] };

/** The part of a step that undoing (or redoing) moved: going back on that leaves the rest alone too. */
export function stepOf(step: BoardStep, moves: readonly BoardPosition[]): BoardStep {
  const moved = new Set(moves.map((position) => position.id));
  const only = (positions: BoardPosition[]) => positions.filter((position) => moved.has(position.id));
  return { id: step.id, before: only(step.before), after: only(step.after) };
}

/** What undoing puts back: only images that are still where the step left them, not ones somebody moved since. */
export function undoable(from: BoardPosition[], to: BoardPosition[], images: readonly SavedImage[]): BoardPosition[] {
  const now = new Map(images.map((image) => [image.id, image.board]));
  const left = new Map(from.map((position) => [position.id, position]));
  return to.filter(({ id }) => {
    const [is, was] = [now.get(id), left.get(id)];
    return is !== undefined && was !== undefined && is.x === was.x && is.y === was.y;
  });
}
