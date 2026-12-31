import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { IMAGE_MAX_BYTES, THUMBNAIL_MAX_BYTES, type ImageUpload, type SavedImage } from "../shared/images.ts";
import { client, newAccount, startServer, type Client, type TestServer } from "./helpers.ts";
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

const announced = { contentType: "image/png", bytes: PNG.length, width: 800, height: 600 };

function put(upload: ImageUpload["upload"], bytes: Buffer): Promise<Response> {
  return fetch(upload.url, { method: upload.method, headers: upload.headers, body: new Uint8Array(bytes) });
}

/** What the apps do: reserve, upload, complete. */
async function saveImage(c: Client, extra: Record<string, unknown> = {}): Promise<SavedImage> {
  const created = await c<ImageUpload>("POST", "/api/images", { ...announced, ...extra });
  assert.equal(created.status, 201);
  assert.equal((await put(created.body.upload, PNG)).status, 200);
  const done = await c<SavedImage>("POST", `/api/images/${created.body.image.id}/complete`);
  assert.equal(done.status, 200);
  return done.body;
}

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16, 5)]);
const withThumbnail = { ...announced, thumbnail: { bytes: JPEG.length } };

test("a thumbnail goes with its image, and access to it is the image's", async () => {
  const alice = await newAccount(server.base, "img_thumb");
  const outsider = await newAccount(server.base, "img_thumb_out");
  const { body } = await alice.c<ImageUpload>("POST", "/api/images", withThumbnail);
  assert.ok(body.thumbnailUpload);
  assert.equal((await put(body.upload, PNG)).status, 200);
  assert.equal((await put(body.thumbnailUpload, JPEG)).status, 200);
  const path = `/api/images/${body.image.id}`;
  assert.equal((await alice.c("GET", `${path}/thumbnail`)).status, 404, "not before it's complete");
  const done = await alice.c<SavedImage>("POST", `${path}/complete`);
  assert.equal(done.body.hasThumbnail, true);
  const bytesAt = async (url: string) => Buffer.from(await (await alice.c.fetch(url)).arrayBuffer());
  assert.deepEqual(await bytesAt(`${path}/thumbnail`), JPEG);
  assert.deepEqual(await bytesAt(`${path}/file`), PNG);
  assert.equal((await outsider.c("GET", `${path}/thumbnail`)).status, 404);
  assert.equal((await client(server.base)("GET", `${path}/thumbnail`)).status, 401);
  await alice.c("DELETE", path);
  assert.equal((await alice.c("GET", `${path}/thumbnail`)).status, 404);
});

test("a missing or wrong thumbnail doesn't stop the image, which stands in for it", async () => {
  const { c } = await newAccount(server.base, "img_thumb_bad");
  for (const sent of [null, Buffer.alloc(JPEG.length, 1), Buffer.concat([JPEG, JPEG])]) {
    const { body } = await c<ImageUpload>("POST", "/api/images", withThumbnail);
    assert.ok(body.thumbnailUpload);
    await put(body.upload, PNG);
    if (sent) await put(body.thumbnailUpload, sent);
    const done = await c<SavedImage>("POST", `/api/images/${body.image.id}/complete`);
    assert.deepEqual([done.status, done.body.hasThumbnail], [200, false]);
    const shown = await c.fetch(`/api/images/${body.image.id}/thumbnail`);
    assert.deepEqual(Buffer.from(await shown.arrayBuffer()), PNG);
  }
  for (const thumbnail of [{ bytes: 0 }, { bytes: THUMBNAIL_MAX_BYTES + 1 }, {}, "yes"]) {
    assert.equal((await c("POST", "/api/images", { ...announced, thumbnail })).status, 400, JSON.stringify(thumbnail));
  }
});

test("thumbnails count towards the allowance", async () => {
  const guest = client(server.base);
  assert.equal((await guest("POST", "/api/guest")).status, 200);
  const reserve = async (extra: Record<string, unknown>) =>
    (await guest("POST", "/api/images", { ...announced, ...extra })).status;
  for (let i = 0; i < 12; i++) assert.equal(await reserve({ bytes: IMAGE_MAX_BYTES }), 201);
  const bytes = 2 * 1024 * 1024 - THUMBNAIL_MAX_BYTES + 1; // 2 MB are left
  assert.equal(await reserve({ bytes, thumbnail: { bytes: THUMBNAIL_MAX_BYTES } }), 413);
  assert.equal(await reserve({ bytes }), 201);
});

test("images from before thumbnails get theirs, and lose both files when they go", async () => {
  const dir = mkdtempSync(join(tmpdir(), "a1-thumbs-"));
  const file = join(dir, "todo.db");
  const db = <T>(work: (db: DatabaseSync) => T): T => {
    const open = new DatabaseSync(file);
    try {
      return work(open);
    } finally {
      open.close();
    }
  };
  // Not spawnSync for what reaches storage: the fake one lives in this process.
  const command = async (args: string[], input = Buffer.alloc(0)) => {
    const child = spawn(process.execPath, ["server/image-thumbnails.ts", ...args], {
      env: { ...process.env, ...storage.env, DATABASE_PATH: file },
      stdio: ["pipe", "pipe", "ignore"],
    });
    child.stdin.end(input);
    const [out, [code]] = await Promise.all([text(child.stdout), once(child, "close")]);
    return { out, code };
  };
  let srv = await startServer(file, storage.env);
  try {
    const { c } = await newAccount(srv.base, "img_backfill");
    const big = await saveImage(c, { width: 1600, height: 1200 });
    await saveImage(c, { width: 640, height: 480 });
    await srv.stop();
    // The database as it was: no columns, and a trigger that only knows the picture.
    db((d) =>
      d.exec(`
        DROP TRIGGER images_deleted;
        ALTER TABLE images DROP COLUMN thumb_key;
        ALTER TABLE images DROP COLUMN thumb_bytes;
        CREATE TRIGGER images_deleted AFTER DELETE ON images BEGIN
          INSERT OR IGNORE INTO image_deletions (storage_key, bytes, queued_at) VALUES (OLD.storage_key, OLD.bytes, 1);
        END;`),
    );
    srv = await startServer(file, storage.env);

    const listed = JSON.parse((await command(["list"])).out);
    assert.deepEqual(
      listed.map((i: { id: number; longSide: number }) => [i.id, i.longSide]),
      [[big.id, 800]],
    );
    assert.equal((await command(["add", String(big.id)], PNG)).code, 1, "only a JPEG");
    assert.equal((await command(["add", String(big.id)], JPEG)).code, 0, "with the server running");
    assert.equal((await command(["list"])).out, "[]");
    assert.equal((await command(["add", String(big.id)], JPEG)).code, 1, "it already has one");
    const back = client(srv.base);
    back.cookie = c.cookie;
    const shown = await back.fetch(`/api/images/${big.id}/thumbnail`);
    assert.deepEqual(Buffer.from(await shown.arrayBuffer()), JPEG);

    const queued = () =>
      db((d) =>
        d
          .prepare("SELECT bytes FROM image_deletions ORDER BY bytes")
          .all()
          .map((r) => r["bytes"]),
      );
    assert.deepEqual(queued(), [JPEG.length], "the repeated one isn't left behind");
    await srv.stop();
    db((d) => d.exec(`DELETE FROM image_deletions; DELETE FROM images WHERE id = ${big.id}`));
    assert.deepEqual(queued(), [JPEG.length, PNG.length]);
  } finally {
    await srv.stop();
    rmSync(dir, { recursive: true });
  }
});
