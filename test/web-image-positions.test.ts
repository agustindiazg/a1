import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { askingForImages, forgetPositions, imagesLoaded, knownPositions, moveImages, positionsArrived, tidyImages, withPositions } from "../web/src/lib/image-positions.ts";
import type { SavedImage } from "../shared/images.ts";

type Answer = (status: number, body: unknown) => void;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  forgetPositions();
});

/** Requests wait here until the test answers them. */
function heldRequests(): Answer[] {
  const waiting: Answer[] = [];
  globalThis.fetch = () =>
    new Promise((resolve) => {
      waiting.push((status, body) => resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })));
    });
  return waiting;
}

const at = (id: number) => knownPositions().get(id)?.position.x;
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
const changed = (id: number, x: number) => ({ projectId: 1, positions: [{ id, x, y: 0, z: 1 }] });
const answered = (id: number, x: number) => ({ ...changed(id, x), previous: changed(id, 0).positions });

test("a list replaces what was known before it was asked for, not what came after", () => {
  positionsArrived(changed(1, 10));
  const asked = askingForImages();
  positionsArrived(changed(2, 20));
  imagesLoaded(asked);
  assert.deepEqual([at(1), at(2)], [undefined, 20]);
});

test("a move shows at once, and older news doesn't take it back while it's on its way", async () => {
  const requests = heldRequests();
  const first = moveImages(1, [{ id: 1, x: 100, y: 0 }], 0);
  const second = moveImages(1, [{ id: 1, x: 200, y: 0 }], 0);
  positionsArrived(changed(1, 5));
  imagesLoaded(askingForImages());
  await settled();
  assert.deepEqual([at(1), requests.length], [200, 1], "one request at a time");
  requests[0]?.(200, answered(1, 100));
  await first;
  assert.equal(at(1), 200, "the second is still on its way");
  await settled();
  requests[1]?.(200, answered(1, 200));
  assert.deepEqual(await second, answered(1, 200));
  positionsArrived(changed(1, 7));
  assert.equal(at(1), 7);
});

test("a move the server doesn't take goes back", async () => {
  const requests = heldRequests();
  const move = moveImages(1, [{ id: 1, x: 100, y: 0 }], 0);
  await settled();
  requests[0]?.(404, { error: "Image not found" });
  assert.equal(await move, null);
  assert.equal(at(1), undefined);
});

test("what others did after a move wins, even heard before its answer", async () => {
  const requests = heldRequests();
  const move = moveImages(1, [{ id: 1, x: 100, y: 0 }], 0);
  await settled();
  positionsArrived(changed(1, 5));
  positionsArrived(changed(1, 100)); // this move's own
  positionsArrived(changed(1, 300));
  assert.equal(at(1), 100);
  requests[0]?.(200, answered(1, 100));
  await move;
  assert.equal(at(1), 300);
});

test("a refused move goes back to the last place heard, or the one before", async () => {
  const requests = heldRequests();
  positionsArrived(changed(1, 10));
  positionsArrived(changed(2, 20));
  const move = moveImages(1, [{ id: 1, x: 100, y: 0 }, { id: 2, x: 100, y: 0 }], 0);
  positionsArrived(changed(2, 30));
  await settled();
  requests[0]?.(500, {});
  await move;
  assert.deepEqual([at(1), at(2)], [10, 30]);
});

test("tidying doesn't take back a move made while it was on its way", async () => {
  const requests = heldRequests();
  const tidied = tidyImages(1, [1, 2], true);
  const move = moveImages(1, [{ id: 1, x: 100, y: 0 }], 0);
  await settled();
  requests[0]?.(200, { projectId: 1, positions: [1, 2, 3].map((id) => ({ id, x: 7, y: 0, z: id })), previous: [] });
  await tidied;
  assert.deepEqual([at(1), at(2), at(3)], [100, 7, 7]);
  await settled();
  requests[1]?.(500, {});
  await move;
  assert.equal(at(1), 7);
});

test("tidying doesn't take back what others did to an image this screen didn't have", async () => {
  const requests = heldRequests();
  const tidied = tidyImages(1, [1], true);
  await settled();
  positionsArrived(changed(2, 800));
  requests[0]?.(200, { projectId: 1, positions: [1, 2, 3].map((id) => ({ id, x: 264, y: 0, z: id })), previous: [] });
  await tidied;
  assert.deepEqual([at(1), at(2), at(3)], [264, 800, 264]);

  // Nor if a list brought it.
  const again = tidyImages(1, [1], true);
  await settled();
  positionsArrived(changed(2, 900));
  imagesLoaded(askingForImages());
  requests[1]?.(200, { projectId: 1, positions: [1, 2].map((id) => ({ id, x: 264, y: 0, z: id })), previous: [] });
  await again;
  assert.equal(at(2), undefined, "the list's place");
});

test("a place counts only on the board it's from", () => {
  positionsArrived(changed(1, 10));
  const image: SavedImage = {
    id: 1, projectId: 2, ownerId: null, uploadedBy: 1, caption: null, sourceUrl: null, contentType: "image/jpeg", bytes: 1,
    width: 500, height: 500, hasThumbnail: false, board: { x: 0, y: 0, z: 1 }, createdAt: 1,
  };
  assert.equal(withPositions([image], knownPositions())[0]?.board.x, 0);
  assert.equal(withPositions([{ ...image, projectId: 1 }], knownPositions())[0]?.board.x, 10);
});

test("signing out drops what was waiting, for the next account not to send it", async () => {
  const requests = heldRequests();
  const first = moveImages(1, [{ id: 1, x: 100, y: 0 }], 0);
  const second = moveImages(1, [{ id: 1, x: 200, y: 0 }], 0);
  await settled();
  forgetPositions();
  requests[0]?.(200, answered(1, 100));
  await Promise.all([first, second]);
  assert.deepEqual([at(1), requests.length], [undefined, 1]);
});
