import assert from "node:assert/strict";
import { test } from "node:test";
import { savedSize, imageFileIn } from "../web/src/lib/images.ts";

test("pictures shrink to fit, keep their shape and are never enlarged", () => {
  assert.deepEqual(savedSize(4000, 3000), { width: 2000, height: 1500 });
  assert.deepEqual(savedSize(1000, 5000), { width: 800, height: 4000 });
  assert.deepEqual(savedSize(640, 480), { width: 640, height: 480 });
  assert.deepEqual(savedSize(20000, 2), { width: 8000, height: 1 });
});

test("the first picture among pasted files is the one used", () => {
  const text = new File(["a"], "a.txt", { type: "text/plain" });
  const png = new File(["b"], "b.png", { type: "image/png" });
  assert.equal(imageFileIn([text, png]), png);
  assert.equal(imageFileIn([text]), null);
  assert.equal(imageFileIn(undefined), null);
});
