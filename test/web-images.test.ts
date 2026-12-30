import assert from "node:assert/strict";
import { test } from "node:test";
import { fitWithin, imageFileIn } from "../web/src/lib/images.ts";

test("pictures shrink to fit, keep their shape and are never enlarged", () => {
  assert.deepEqual(fitWithin(4000, 3000), { width: 2000, height: 1500 });
  assert.deepEqual(fitWithin(1000, 5000), { width: 400, height: 2000 });
  assert.deepEqual(fitWithin(640, 480), { width: 640, height: 480 });
  assert.deepEqual(fitWithin(20000, 2), { width: 2000, height: 1 });
});

test("the first picture among pasted files is the one used", () => {
  const text = new File(["a"], "a.txt", { type: "text/plain" });
  const png = new File(["b"], "b.png", { type: "image/png" });
  assert.equal(imageFileIn([text, png]), png);
  assert.equal(imageFileIn([text]), null);
  assert.equal(imageFileIn(undefined), null);
});
