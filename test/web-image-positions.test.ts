import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { askingForImages, imagesLoaded, knownPositions, moveImages, positionsArrived } from "../web/src/lib/image-positions.ts";

type Answer = (status: number, body: unknown) => void;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  imagesLoaded(askingForImages());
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

test("a list replaces what was known before it was asked for, not what came after", () => {
  positionsArrived(changed(1, 10));
  const asked = askingForImages();
  positionsArrived(changed(2, 20));
  imagesLoaded(asked);
  assert.deepEqual([at(1), at(2)], [undefined, 20]);
});

test("a move shows at once, and older news doesn't take it back while it's on its way", async () => {
  const requests = heldRequests();
  const first = moveImages(1, [{ id: 1, x: 100, y: 0 }]);
  const second = moveImages(1, [{ id: 1, x: 200, y: 0 }]);
  positionsArrived(changed(1, 5));
  imagesLoaded(askingForImages());
  await settled();
  assert.deepEqual([at(1), requests.length], [200, 1], "one request at a time");
  requests[0]?.(200, changed(1, 100));
  await first;
  assert.equal(at(1), 200, "the second is still on its way");
  await settled();
  requests[1]?.(200, changed(1, 200));
  assert.deepEqual(await second, changed(1, 200).positions);
  positionsArrived(changed(1, 7));
  assert.equal(at(1), 7);
});

test("a move the server doesn't take goes back", async () => {
  const requests = heldRequests();
  const move = moveImages(1, [{ id: 1, x: 100, y: 0 }]);
  await settled();
  requests[0]?.(404, { error: "Image not found" });
  assert.equal(await move, null);
  assert.equal(at(1), undefined);
});
