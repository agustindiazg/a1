import assert from "node:assert/strict";
import { test } from "node:test";
import { scaledSize } from "../shared/images.ts";
import { gallery, imageFileIn } from "../web/src/lib/images.ts";

test("pictures shrink to fit, keep their shape and are never enlarged", () => {
  const savedSize = (width: number, height: number) => scaledSize(width, height, 2000);
  assert.deepEqual(savedSize(4000, 3000), { width: 2000, height: 1500 });
  assert.deepEqual(savedSize(1000, 5000), { width: 800, height: 4000 });
  assert.deepEqual(savedSize(640, 480), { width: 640, height: 480 });
  assert.deepEqual(savedSize(20000, 2), { width: 8000, height: 1 });
  assert.deepEqual(scaledSize(800, 4000, 800), { width: 320, height: 1600 }, "a thumbnail keeps the same shape");
});

test("the first picture among pasted files is the one used", () => {
  const text = new File(["a"], "a.txt", { type: "text/plain" });
  const png = new File(["b"], "b.png", { type: "image/png" });
  assert.equal(imageFileIn([text, png]), png);
  assert.equal(imageFileIn([text]), null);
  assert.equal(imageFileIn(undefined), null);
});

test("the viewer keeps its order and place as pictures come and go", () => {
  const some = (...ids: number[]) => ids.map((id) => ({ id }));
  const show = (current: number, ...visible: number[]) => {
    const { images, current: on } = gallery([3, 2, 1], current, some(...visible));
    return [images.map((image) => image.id), on?.id];
  };
  assert.deepEqual(show(2, 4, 3, 2, 1), [[3, 2, 1], 2]);
  assert.deepEqual(show(2, 3, 1), [[3, 1], 1]);
  assert.deepEqual(show(1, 3, 2), [[3, 2], 2]);
  assert.deepEqual(show(1), [[], undefined]);
});
