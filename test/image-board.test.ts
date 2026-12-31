import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOARD_LIMIT, BOARD_WIDTH, boardSize, type BoardChange, type ImageUpload, type SavedImage } from "../shared/images.ts";
import type { ApiToken, Project } from "../shared/types.ts";
import { asToken, client, mcpTool, newAccount, startServer, subscribe, type Client, type TestServer } from "./helpers.ts";
import { startFakeStorage } from "./fake-storage.ts";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]);

let storage: Awaited<ReturnType<typeof startFakeStorage>>;
let server: TestServer;
before(async () => {
  storage = await startFakeStorage();
  server = await startServer(":memory:", storage.env);
});
after(async () => {
  await server.stop();
  storage.stop();
});

async function saveImage(c: Client, projectId: number | null, size = { width: 500, height: 500 }): Promise<SavedImage> {
  const { body } = await c<ImageUpload>("POST", "/api/images", { contentType: "image/png", bytes: PNG.length, ...size, projectId });
  const { url, method, headers } = body.upload;
  await fetch(url, { method, headers, body: new Uint8Array(PNG) });
  return (await c<SavedImage>("POST", `/api/images/${body.image.id}/complete`)).body;
}

async function project(c: Client, memberId?: number): Promise<number> {
  const { id } = (await c<Project>("POST", "/api/projects", { name: "Casa" })).body;
  if (memberId !== undefined) await c("POST", `/api/projects/${id}/members`, { userId: memberId });
  return id;
}

const listOf = async (c: Client) => (await c<SavedImage[]>("GET", "/api/images")).body;
const boardOf = async (c: Client, id: number) => (await listOf(c)).find((image) => image.id === id)?.board;

function overlapping(images: SavedImage[]): string[] {
  const boxes = images.map((image) => ({ id: image.id, ...image.board, ...boardSize(image) }));
  return boxes.flatMap((a, i) =>
    boxes
      .slice(i + 1)
      .filter((b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height)
      .map((b) => `${a.id} and ${b.id}`),
  );
}

test("new images take a free place on their board, and a moved one takes a place on the other", async () => {
  const { c } = await newAccount(server.base, "board_new");
  const projectId = await project(c);
  const sizes = [[500, 500], [500, 2000], [2000, 500], [400, 300], [300, 400], [500, 500]] as const;
  for (const [width, height] of sizes) await saveImage(c, projectId, { width, height });
  const images = await listOf(c);
  assert.deepEqual(overlapping(images), []);
  assert.deepEqual(new Set(images.map((image) => image.board.z)), new Set([1, 2, 3, 4, 5, 6]));

  const lonely = await saveImage(c, null);
  assert.deepEqual(lonely.board, { x: 0, y: 0, z: 1 }, "private images have a board of their own");
  const moved = (await c<SavedImage>("PATCH", `/api/images/${lonely.id}`, { projectId })).body;
  assert.equal(moved.board.z, 7);
  assert.deepEqual(overlapping(await listOf(c)), []);
});

test("members see a move live, and it's all or nothing", async (t) => {
  const alice = await newAccount(server.base, "board_alice");
  const bob = await newAccount(server.base, "board_bob");
  const outsider = await newAccount(server.base, "board_out");
  const projectId = await project(alice.c, bob.id);
  const [first, second] = [await saveImage(alice.c, projectId), await saveImage(alice.c, projectId)];
  const secret = await saveImage(alice.c, null);
  const bobs = await subscribe(server.base, bob.c.cookie);
  const others = await subscribe(server.base, outsider.c.cookie);
  t.after(() => {
    bobs.close();
    others.close();
  });

  const move = (c: Client, images: unknown, place: number | null = projectId) => c<BoardChange>("POST", "/api/image-board/move", { projectId: place, images });
  const done = await move(alice.c, [{ id: first.id, x: 900.4, y: -50 }]);
  const expected = { projectId, positions: [{ id: first.id, x: 900, y: -50, z: 3 }] };
  assert.deepEqual([done.status, done.body], [200, expected]);
  assert.deepEqual(await bobs.next("image-board"), expected);
  assert.deepEqual(await boardOf(bob.c, first.id), { x: 900, y: -50, z: 3 });
  const back = await move(bob.c, [{ id: first.id, ...first.board }]);
  assert.deepEqual(back.body.positions, [{ id: first.id, ...first.board }], "an undo restores the layer too");
  await bobs.next("image-board");

  assert.equal((await move(outsider.c, [{ id: first.id, x: 0, y: 0 }])).status, 404);
  assert.equal((await move(bob.c, [{ id: secret.id, x: 0, y: 0 }], null)).status, 404);
  assert.equal((await move(bob.c, [{ id: second.id, x: 7, y: 7 }, { id: secret.id, x: 0, y: 0 }])).status, 404);
  assert.deepEqual(await boardOf(bob.c, second.id), second.board);
  await alice.c("DELETE", `/api/images/${second.id}`);
  assert.equal((await move(alice.c, [{ id: second.id, x: 0, y: 0 }])).status, 404, "it's in the trash");
  const one = { id: first.id, x: 0, y: 0 };
  for (const bad of [undefined, [], [one, one], [{ ...one, x: "0" }], [{ ...one, y: BOARD_LIMIT + 1 }], [{ ...one, z: 0 }], [{ x: 0, y: 0 }], ["1"]]) {
    assert.equal((await move(alice.c, bad)).status, 400, JSON.stringify(bad));
  }
  await bobs.none("image-board");
  await others.none("image-board");

  assert.equal((await move(alice.c, [{ id: secret.id, x: 5, y: 5 }], null)).status, 200);
  await bobs.none("image-board");
});

test("tidying lines up everything, or only what's chosen", async () => {
  const { c } = await newAccount(server.base, "board_tidy");
  const projectId = await project(c);
  const ids: number[] = [];
  for (let i = 0; i < 7; i++) ids.push((await saveImage(c, projectId, { width: 300, height: 200 + i * 90 })).id);
  const piled = ids.map((id) => ({ id, x: 100, y: 200 }));
  await c("POST", "/api/image-board/move", { projectId, images: piled });

  const some = await c<BoardChange>("POST", "/api/image-board/arrange", { projectId, imageIds: ids.slice(0, 2) });
  assert.deepEqual(some.body.positions.map((p) => [p.id, p.x, p.y]), [[ids[1], 100, 200], [ids[0], 100 + BOARD_WIDTH + 14, 200]]);
  const all = await c<BoardChange>("POST", "/api/image-board/arrange", { projectId });
  assert.equal(all.body.positions.length, 7);
  assert.deepEqual(all.body.positions[0], { id: ids.at(-1), x: 100, y: 200, z: all.body.positions[0]?.z }, "the newest first");
  assert.deepEqual(overlapping(await listOf(c)), []);
  assert.equal((await c("POST", "/api/image-board/arrange", { projectId, imageIds: [999_999] })).status, 404);
});

test("agents arrange a board and can put it back; a token limited to projects stays in them", async () => {
  const { c } = await newAccount(server.base, "board_agent");
  const projectId = await project(c);
  const image = await saveImage(c, projectId);
  const secret = await saveImage(c, null);
  const token = async (extra: Record<string, unknown> = {}) =>
    (await c<{ token: ApiToken; secret: string }>("POST", "/api/tokens", { name: "agent", scopes: ["read", "notes:write"], ...extra })).body.secret;
  type Arranged = { images: { id: number; x: number }[]; undo: { tool: string; arguments: Record<string, unknown> } };
  const call = mcpTool(server.base, await token());
  const moved = await call<Arranged>("arrange_images", { projectId, images: [{ id: image.id, x: 640, y: 10 }] });
  assert.equal(moved.data?.images[0]?.x, 640);
  const listed = await call<{ images: { canvas: { x: number } }[] }>("list_images", { projectId });
  assert.equal(listed.data?.images[0]?.canvas.x, 640);
  assert.ok(moved.data);
  await call(moved.data.undo.tool, moved.data.undo.arguments);
  assert.deepEqual(await boardOf(c, image.id), image.board);
  assert.equal((await call("arrange_images", { projectId, images: [{ id: image.id, x: 0, y: 0 }], imageIds: [image.id] })).isError, true);
  assert.equal((await call("arrange_images", { projectId: null })).isError, false);

  const limited = await token({ allowedProjectIds: [projectId] });
  const rest = asToken(server.base, limited);
  assert.equal((await rest("POST", "/api/image-board/move", { projectId: null, images: [{ id: secret.id, x: 1, y: 1 }] })).status, 403);
  assert.equal((await rest("POST", "/api/image-board/arrange", { projectId })).status, 200);
});

test("images from before the Canvas start in tidy columns", async () => {
  const dir = mkdtempSync(join(tmpdir(), "a1-board-"));
  const file = join(dir, "todo.db");
  let srv = await startServer(file, storage.env);
  try {
    const { c } = await newAccount(srv.base, "board_old");
    for (let i = 0; i < 5; i++) await saveImage(c, null, { width: 400, height: 300 + i * 100 });
    await srv.stop();
    const db = new DatabaseSync(file);
    db.exec("ALTER TABLE images DROP COLUMN board_x; ALTER TABLE images DROP COLUMN board_y; ALTER TABLE images DROP COLUMN board_z");
    db.close();
    srv = await startServer(file, storage.env);
    const back = client(srv.base);
    back.cookie = c.cookie;
    const images = await listOf(back);
    assert.deepEqual(images.map((image) => image.board.z), [5, 4, 3, 2, 1]);
    assert.deepEqual(images[0]?.board, { x: 0, y: 0, z: 5 });
    assert.deepEqual(overlapping(images), []);
  } finally {
    await srv.stop();
    rmSync(dir, { recursive: true });
  }
});
