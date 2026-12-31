import assert from "node:assert/strict";
import { test } from "node:test";
import { BoardGestures, type BoardActions, type PointerDown } from "../web/src/lib/board-gestures.ts";
import { fitCamera, revealCamera, startCamera, stepOf, toBoard, touchedBy, undoable, zoomAt } from "../web/src/lib/image-board.ts";
import { refused, travel, type History } from "../web/src/lib/board-history.ts";
import type { SavedImage } from "../shared/images.ts";

const image = (id: number, x: number, y: number): SavedImage => ({
  id, projectId: 1, ownerId: null, uploadedBy: 1, caption: null, sourceUrl: null, contentType: "image/jpeg", bytes: 1,
  width: 500, height: 500, hasThumbnail: false, board: { x, y, z: id }, createdAt: id,
});
const screen = { width: 1000, height: 600 };

test("zooming keeps what's under the pointer in place, within limits", () => {
  const camera = { x: 30, y: -20, zoom: 0.8 };
  const at = { x: 400, y: 300 };
  assert.deepEqual(toBoard(zoomAt(camera, 1.5, at), at).x.toFixed(6), toBoard(camera, at).x.toFixed(6));
  assert.equal(zoomAt(camera, 1000, at).zoom, 2.5);
  assert.equal(zoomAt(camera, 0, at).zoom, 0.08);
});

test("the board opens whole, or from its corner when images would be too small", () => {
  const small = [{ x: 100, y: 100, width: 250, height: 250 }];
  assert.deepEqual(startCamera(small, screen), fitCamera(small, screen));
  const huge = [{ x: -500, y: 40, width: 9000, height: 9000 }];
  assert.ok(fitCamera(huge, screen).zoom < 0.1);
  const start = startCamera(huge, screen);
  assert.deepEqual([start.zoom, -500 * start.zoom + start.x, 40 * start.zoom + start.y], [0.42, 24, 24]);
  assert.ok(Number.isFinite(fitCamera([], screen).zoom));
});

test("an image off the screen comes into view, and one in view stays", () => {
  const camera = { x: 0, y: 0, zoom: 1 };
  assert.deepEqual(revealCamera(camera, { x: 100, y: 100, width: 250, height: 250 }, screen), camera);
  assert.deepEqual(revealCamera(camera, { x: 1200, y: -300, width: 250, height: 250 }, screen), { x: -474, y: 324, zoom: 1 });
});

test("a marquee takes what it touches", () => {
  const images = [image(1, 0, 0), image(2, 300, 0), image(3, 600, 0)];
  assert.deepEqual(touchedBy({ x: 200, y: 200, width: 150, height: 10 }, images), [1, 2]);
});

test("undoing leaves alone what somebody moved since", () => {
  const before = [{ id: 1, x: 0, y: 0, z: 1 }, { id: 2, x: 0, y: 0, z: 2 }, { id: 3, x: 0, y: 0, z: 3 }];
  const after = before.map((position) => ({ ...position, x: 50 }));
  // 2 was moved again, and 3 was deleted.
  assert.deepEqual(undoable(after, before, [image(1, 50, 0), image(2, 80, 0)]), [before[0]]);
  // And doing it again doesn't move them either.
  assert.deepEqual(stepOf({ id: 1, before, after }, [{ id: 1, x: 0, y: 0, z: 1 }]), { id: 1, before: [before[0]], after: [after[0]] });
});

/** Image 1 went from 0 to 100, and then to 200. */
const twoMoves = (): History => ({
  done: [1, 2].map((id) => ({ id, before: [{ id: 1, x: (id - 1) * 100, y: 0, z: 1 }], after: [{ id: 1, x: id * 100, y: 0, z: 1 }] })),
  undone: [],
});
const ids = ({ done, undone }: History) => [done.map((step) => step.id), undone.map((step) => step.id)];

function go(history: History, from: keyof History, x: number) {
  const going = travel(history, from, [image(1, x, 0)]);
  assert.ok(going);
  return going;
}

test("undos the server refuses can be tried again, in their order", () => {
  const second = go(twoMoves(), "done", 200);
  const first = go(second.history, "done", 100);
  assert.deepEqual(ids(first.history), [[], [2, 1]]);
  assert.deepEqual(ids(refused(refused(first.history, second.travel), first.travel)), [[1, 2], []]);
  const redone = go(first.history, "undone", 0);
  const both = go(redone.history, "undone", 100);
  assert.deepEqual(ids(refused(refused(both.history, redone.travel), both.travel)), [[], [2, 1]]);
});

test("a refused undo or redo doesn't come back over something newer", () => {
  const undone = go(twoMoves(), "done", 200);
  const redone = go(undone.history, "undone", 100);
  assert.deepEqual(ids(refused(redone.history, undone.travel)), [[1, 2], []], "it was redone since");
  const newer = { id: 3, before: [], after: [{ id: 1, x: 300, y: 0, z: 1 }] };
  assert.deepEqual(ids(refused({ done: [...undone.history.done, newer], undone: [] }, undone.travel)), [[1, 3], []]);
  assert.deepEqual(ids(refused({ done: [...redone.history.done, newer], undone: [] }, redone.travel)), [[1, 3], []]);
});

test("a board never opens or fits on an empty part", () => {
  const phone = { width: 390, height: 600 };
  const far = [{ x: 0, y: 6000, width: 250, height: 250 }, { x: 6000, y: 0, width: 250, height: 250 }];
  for (const camera of [fitCamera(far, phone), startCamera(far, phone)]) {
    const [from, to] = [toBoard(camera, { x: 0, y: 0 }), toBoard(camera, { x: phone.width, y: phone.height })];
    assert.ok(far.some((box) => box.x < to.x && box.x + box.width > from.x && box.y < to.y && box.y + box.height > from.y));
  }
});

/** Records what the gestures ask for. */
function recorder() {
  const calls: string[] = [];
  const log = (name: string) => (...args: unknown[]) => void calls.push([name, ...args.map((arg) => JSON.stringify(arg))].join(" "));
  const actions: BoardActions = {
    pan: log("pan"), zoom: log("zoom"), lift: log("lift"), drag: log("drag"), drop: log("drop"), letGo: log("letGo"),
    marquee: log("marquee"), marqueeEnd: log("marqueeEnd"), open: log("open"), select: log("select"),
  };
  const gestures = new BoardGestures();
  gestures.use(actions);
  const down = (extra: Partial<PointerDown> = {}) =>
    gestures.down({ id: 1, at: { x: 0, y: 0 }, touch: false, imageId: null, adding: false, grabbing: false, ...extra });
  const up = (time = 0, id = 1) => gestures.up(id, { cancelled: false, time });
  return { gestures, down, up, taken: () => calls.splice(0) };
}

test("the mouse selects with a click, opens with two, drags images and draws a marquee", () => {
  const { gestures, down, up, taken } = recorder();
  down({ imageId: 7 });
  gestures.move(1, { x: 2, y: 2 }); // a hand is never quite still
  up(1000);
  down({ imageId: 7 });
  up(1200);
  assert.deepEqual(taken(), ["select 7 false", "open 7"]);
  down({ imageId: 7 });
  gestures.move(1, { x: 30, y: 0 });
  up(5000);
  assert.deepEqual(taken(), ['lift 7 {"x":0,"y":0}', 'drag {"x":30,"y":0}', "drop"]);
  down({ adding: true });
  gestures.move(1, { x: 30, y: 40 });
  up();
  assert.deepEqual(taken(), ['marquee {"x":0,"y":0} {"x":30,"y":40} true', "marqueeEnd"]);
  down({ imageId: 7, grabbing: true });
  gestures.move(1, { x: 5, y: 0 });
  up();
  assert.deepEqual(taken(), ['pan {"x":5,"y":0}']);
});

test("a finger moves around, opens with a tap and picks an image up when it's held", () => {
  const { gestures, down, up, taken } = recorder();
  const touch = { touch: true, imageId: 7 };
  down(touch);
  gestures.move(1, { x: 20, y: 0 });
  assert.equal(gestures.hold(1), false, "it was already moving");
  up();
  assert.deepEqual(taken(), ['pan {"x":20,"y":0}']);
  down(touch);
  up();
  assert.deepEqual(taken(), ["open 7"]);
  down(touch);
  assert.equal(gestures.hold(1), true);
  gestures.move(1, { x: 3, y: 0 });
  up();
  assert.deepEqual(taken(), ['lift 7 {"x":0,"y":0}', 'drag {"x":3,"y":0}', "drop"]);
});

test("two fingers zoom, and the one that stays goes on moving around", () => {
  const { gestures, down, up, taken } = recorder();
  down({ touch: true, imageId: 7 });
  down({ id: 2, touch: true, at: { x: 100, y: 0 } });
  assert.equal(gestures.hold(1), false);
  gestures.move(2, { x: 200, y: 0 });
  assert.deepEqual(taken(), ['pan {"x":50,"y":0}', 'zoom 2 {"x":100,"y":0}']);
  up(0, 1);
  gestures.move(2, { x: 210, y: 0 });
  up(0, 2);
  assert.deepEqual(taken(), ['pan {"x":10,"y":0}'], "and it isn't a tap");
});

test("a third finger that leaves doesn't make the board jump", () => {
  const { gestures, down, up, taken } = recorder();
  down({ touch: true });
  down({ id: 2, touch: true, at: { x: 100, y: 0 } });
  down({ id: 3, touch: true, at: { x: 100, y: 500 } });
  up(0, 1);
  gestures.move(2, { x: 100, y: 10 });
  assert.deepEqual(taken(), ['pan {"x":0,"y":5}', 'zoom 0.98 {"x":100,"y":255}']);
});

test("an image goes back if the system takes the pointer away", () => {
  const { gestures, down, taken } = recorder();
  down({ imageId: 7 });
  gestures.move(1, { x: 30, y: 0 });
  gestures.up(1, { cancelled: true, time: 0 });
  assert.deepEqual(taken(), ['lift 7 {"x":0,"y":0}', 'drag {"x":30,"y":0}', "letGo"]);
});
