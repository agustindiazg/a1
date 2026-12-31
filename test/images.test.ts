import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signUrl } from "../server/storage.ts";
import { IMAGE_MAX_BYTES, type ImageUpload, type SavedImage } from "../shared/images.ts";
import type { AccountExport, ApiToken, Project } from "../shared/types.ts";
import {
  asToken,
  client,
  mcpTool,
  newAccount,
  startServer,
  subscribe,
  type Client,
  type TestServer,
} from "./helpers.ts";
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

const listOf = async (c: Client) => (await c<SavedImage[]>("GET", "/api/images")).body;

async function sharedProject(owner: Client, memberId: number): Promise<number> {
  const { id } = (await owner<Project>("POST", "/api/projects", { name: "Casa" })).body;
  assert.equal((await owner("POST", `/api/projects/${id}/members`, { userId: memberId })).status, 200);
  return id;
}

async function token(c: Client, extra: Record<string, unknown> = {}): Promise<string> {
  const body = { name: "agent", scopes: ["read", "notes:write"], ...extra };
  return (await c<{ token: ApiToken; secret: string }>("POST", "/api/tokens", body)).body.secret;
}

test("signed URLs match AWS's published Signature Version 4 example", () => {
  const url = signUrl({
    method: "GET",
    url: "https://examplebucket.s3.amazonaws.com/test.txt",
    region: "us-east-1",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    signedAt: new Date("2013-05-24T00:00:00Z"),
    expiresSeconds: 86400,
  });
  assert.equal(
    new URL(url).searchParams.get("X-Amz-Signature"),
    "aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
  );
});

test("an image uploads straight to storage and appears for project members only once it's complete", async (t) => {
  const alice = await newAccount(server.base, "img_alice");
  const bob = await newAccount(server.base, "img_bob");
  const outsider = await newAccount(server.base, "img_outsider");
  const projectId = await sharedProject(alice.c, bob.id);
  const bobStream = await subscribe(server.base, bob.c.cookie);
  const outsiderStream = await subscribe(server.base, outsider.c.cookie);
  t.after(() => {
    bobStream.close();
    outsiderStream.close();
  });

  const input = { ...announced, projectId, caption: "  Paleta  ", sourceUrl: "https://Example.test/post" };
  const { status, body } = await alice.c<ImageUpload>("POST", "/api/images", input);
  assert.equal(status, 201);
  const path = `/api/images/${body.image.id}`;
  const signed = new URL(body.upload.url).searchParams.get("X-Amz-SignedHeaders");
  assert.equal(
    signed,
    "cache-control;content-length;content-type;host;if-none-match",
    "type and size are part of the permission",
  );

  assert.equal((await alice.c("POST", `${path}/complete`)).status, 409, "nothing uploaded yet");
  assert.deepEqual(await listOf(alice.c), []);
  assert.equal((await alice.c("GET", `${path}/file`)).status, 404);
  assert.equal((await put(body.upload, PNG)).status, 200);
  assert.equal((await bob.c("POST", `${path}/complete`)).status, 404, "only the uploader finishes it");
  await bobStream.none("images-changed");

  const done = await alice.c<SavedImage>("POST", `${path}/complete`);
  assert.deepEqual(done.body, {
    id: body.image.id,
    projectId,
    ownerId: null,
    uploadedBy: alice.id,
    caption: "Paleta",
    sourceUrl: "https://example.test/post",
    ...announced,
    hasThumbnail: false,
    board: { x: 0, y: 0, z: 1 },
    createdAt: body.image.createdAt,
  });
  assert.deepEqual(await bobStream.next("images-changed"), {});
  assert.equal((await alice.c("POST", `${path}/complete`)).status, 200, "a retry is fine");
  await bobStream.none("images-changed");
  await outsiderStream.none("images-changed");

  assert.deepEqual(await listOf(bob.c), [done.body]);
  const picture = await bob.c.fetch(`${path}/file`);
  assert.equal(picture.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await picture.arrayBuffer()), PNG);
  assert.deepEqual(await listOf(outsider.c), []);
  assert.equal((await outsider.c("GET", `${path}/file`)).status, 404);
  assert.equal((await client(server.base)("GET", `${path}/file`)).status, 401);
});

test("members edit, move, delete and restore; a private image is its owner's alone", async () => {
  const alice = await newAccount(server.base, "img_alice2");
  const bob = await newAccount(server.base, "img_bob2");
  const projectId = await sharedProject(alice.c, bob.id);
  const path = `/api/images/${(await saveImage(alice.c)).id}`;
  for (const [method, url] of [
    ["PATCH", path],
    ["DELETE", path],
    ["POST", `${path}/restore`],
    ["GET", `${path}/file`],
  ] as const) {
    const res = await bob.c(method, url, method === "PATCH" ? { caption: "mine" } : undefined);
    assert.equal(res.status, 404, `${method} ${url}`);
  }

  const moved = await alice.c<SavedImage>("PATCH", path, { projectId });
  assert.deepEqual([moved.body.projectId, moved.body.ownerId], [projectId, null]);
  const captioned = await bob.c<SavedImage>("PATCH", path, { caption: "Me gusta" });
  assert.deepEqual([captioned.body.caption, captioned.body.uploadedBy], ["Me gusta", alice.id]);
  assert.equal((await bob.c("DELETE", path)).status, 200);
  assert.deepEqual(await listOf(alice.c), []);
  assert.equal((await alice.c("GET", `${path}/file`)).status, 404);
  assert.equal((await alice.c("DELETE", path)).status, 404);
  assert.equal((await alice.c("POST", `${path}/restore`)).status, 200);
  assert.equal((await alice.c("POST", `${path}/restore`)).status, 409);
  assert.equal((await bob.c("PATCH", path, {})).status, 400);

  await alice.c("DELETE", `/api/projects/${projectId}/members/${bob.id}`);
  assert.equal((await bob.c("GET", `${path}/file`)).status, 404, "leaving the project ends access");
  const exported = (await alice.c<AccountExport>("GET", "/api/me/export")).body.images;
  assert.deepEqual(
    exported.map((i) => i.caption),
    ["Me gusta"],
  );
});

test("the uploader can't read or replace an image after someone else makes it private", async () => {
  const alice = await newAccount(server.base, "img_alice3");
  const bob = await newAccount(server.base, "img_bob3");
  const projectId = await sharedProject(alice.c, bob.id);
  const { body } = await alice.c<ImageUpload>("POST", "/api/images", { ...announced, projectId });
  await put(body.upload, PNG);
  const path = `/api/images/${body.image.id}`;
  assert.equal((await alice.c("POST", `${path}/complete`)).status, 200);
  assert.equal((await bob.c("PATCH", path, { projectId: null, caption: "secreto" })).status, 200);

  assert.equal((await alice.c("POST", `${path}/complete`)).status, 404);
  const other = Buffer.from(PNG).fill(9, 20);
  assert.equal((await put(body.upload, other)).status, 412, "the upload URL works once");
  const seen = await bob.c.fetch(`${path}/file`);
  assert.deepEqual(Buffer.from(await seen.arrayBuffer()), PNG);
});

test("bytes waiting to be deleted still count towards everyone's total", async () => {
  // A limit of about 60 bytes: one picture fits, two don't.
  const small = await startServer(":memory:", { ...storage.env, IMAGE_STORAGE_LIMIT_GB: String(60 / 1024 ** 3) });
  try {
    const guest = client(small.base);
    await guest("POST", "/api/guest");
    await saveImage(guest);
    assert.equal((await guest("POST", "/api/logout")).status, 200, "a guest is deleted on the way out");
    const { c } = await newAccount(small.base, "img_total");
    assert.equal((await c("POST", "/api/images", announced)).status, 507);
  } finally {
    await small.stop();
  }
});

test("a request can look at one picture, and many requests take turns", async () => {
  const alice = await newAccount(server.base, "img_batch");
  const { id } = await saveImage(alice.c);
  const post = asToken(server.base, await token(alice.c));
  const view = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "view_image", arguments: { imageId: id } },
  };
  assert.equal((await post("POST", "/mcp", [view, { ...view, id: 2 }])).status, 400);
  assert.equal((await post("POST", "/mcp", [view, { jsonrpc: "2.0", id: 2, method: "ping" }])).status, 200);
  const many = await Promise.all(
    Array.from({ length: 12 }, async () => {
      const res = await post("POST", "/mcp", view);
      await res.text();
      return res.status;
    }),
  );
  assert.deepEqual(new Set(many), new Set([200]));
});

test("a picture's turn lasts until its work is done, even if the reader left", async () => {
  const { withPictureSlot } = await import("../server/picture-slots.ts");
  const gone = () => Object.assign(new EventEmitter(), { destroyed: false, destroy: () => undefined });
  let running = 0;
  let most = 0;
  const finish: (() => void)[] = [];
  const jobs = Array.from({ length: 5 }, () => {
    const res = gone();
    return withPictureSlot(res, async () => {
      most = Math.max(most, ++running);
      res.emit("close");
      await new Promise<void>((resolve) => finish.push(resolve));
      running--;
    });
  });
  while (finish.length < 3) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(finish.length, 3, "closing the connection doesn't let a fourth in");
  while (running > 0) {
    finish.shift()?.();
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.deepEqual(await Promise.all(jobs), Array(5).fill(true));
  assert.equal(most, 3);
});

test("a reader who leaves the queue frees their place in it", async () => {
  const { withPictureSlot } = await import("../server/picture-slots.ts");
  const reader = () => Object.assign(new EventEmitter(), { destroyed: false, destroy: () => undefined });
  const active = Array.from({ length: 3 }, reader);
  const running = active.map((res) => withPictureSlot(res, async () => undefined));
  const left = Array.from({ length: 40 }, reader);
  const gone = left.map((res) => withPictureSlot(res, async () => assert.fail("nobody is there to see it")));
  assert.equal(await withPictureSlot(reader(), async () => undefined), false, "the queue is full");
  for (const res of left) res.emit("close");
  assert.deepEqual(new Set(await Promise.all(gone)), new Set([false]));
  const late = reader();
  const served = withPictureSlot(late, async () => void late.emit("close"));
  for (const res of active) res.emit("close");
  assert.equal(await served, true);
  await Promise.all(running);
});

test("refuses bad input, and bytes that aren't what was announced", async () => {
  const { c } = await newAccount(server.base, "img_checks");
  const cases: [Record<string, unknown>, number][] = [
    [{ contentType: "image/svg+xml" }, 415],
    [{ bytes: IMAGE_MAX_BYTES + 1 }, 413],
    [{ bytes: 0 }, 400],
    [{ width: 0 }, 400],
    [{ height: 1.5 }, 400],
    [{ caption: "x".repeat(501) }, 400],
    [{ sourceUrl: "javascript:alert(1)" }, 400],
    [{ projectId: 999_999 }, 404],
  ];
  for (const [change, status] of cases) {
    assert.equal((await c("POST", "/api/images", { ...announced, ...change })).status, status, JSON.stringify(change));
  }
  for (const wrong of [Buffer.concat([PNG, PNG]), Buffer.alloc(PNG.length, 1)]) {
    const { body } = await c<ImageUpload>("POST", "/api/images", announced);
    await put(body.upload, wrong);
    assert.equal((await c("POST", `/api/images/${body.image.id}/complete`)).status, 415);
    assert.equal((await c("POST", `/api/images/${body.image.id}/complete`)).status, 404, "it has to start again");
  }
});

test("says so when storage is missing or down, and a failed check can be retried", async () => {
  const { c } = await newAccount(server.base, "img_down");
  const { body } = await c<ImageUpload>("POST", "/api/images", announced);
  await put(body.upload, PNG);
  storage.state.down = true;
  assert.equal((await c("POST", `/api/images/${body.image.id}/complete`)).status, 502);
  storage.state.down = false;
  assert.equal((await c("POST", `/api/images/${body.image.id}/complete`)).status, 200);

  const bare = await startServer(":memory:", { R2_ENDPOINT: "", R2_BUCKET: "" });
  try {
    const other = await newAccount(bare.base, "img_bare");
    assert.equal((await other.c("POST", "/api/images", announced)).status, 503);
    assert.deepEqual(await listOf(other.c), []);
  } finally {
    await bare.stop();
  }
});

test("guests get a smaller allowance, counted when the upload is reserved", async () => {
  const guest = client(server.base);
  assert.equal((await guest("POST", "/api/guest")).status, 200);
  const big = { ...announced, bytes: IMAGE_MAX_BYTES };
  const statuses: number[] = [];
  for (let i = 0; i < 13; i++) statuses.push((await guest("POST", "/api/images", big)).status);
  assert.deepEqual(statuses, [...Array<number>(12).fill(201), 413], "12 × 4 MB fit in 50 MB");
});

test("agents list, see, caption, delete and restore images; a token limited to projects stays in them", async () => {
  const alice = await newAccount(server.base, "img_agent");
  const inProject = await saveImage(alice.c, { projectId: alice.projectId, caption: "Árbol rojo" });
  const secret = await saveImage(alice.c, { caption: "Privada" });
  const call = mcpTool(server.base, await token(alice.c));

  const found = await call<{ images: { id: number }[]; total: number }>("list_images", { query: "arbol" });
  assert.deepEqual(
    found.data?.images.map((i) => i.id),
    [inProject.id],
  );

  const res = await asToken(server.base, await token(alice.c))("POST", "/mcp", {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "view_image", arguments: { imageId: secret.id } },
  });
  const { result } = JSON.parse(await res.text());
  assert.equal(result.structuredContent.image.caption, "Privada");
  assert.deepEqual(result.content[1], { type: "image", data: PNG.toString("base64"), mimeType: "image/png" });

  assert.equal((await call("update_image", { imageId: secret.id, caption: null })).isError, false);
  assert.equal((await call("update_image", { imageId: secret.id })).isError, true);
  assert.equal((await call("delete_image", { imageId: secret.id })).isError, false);
  assert.equal((await call("view_image", { imageId: secret.id })).text, "Image not found");
  assert.equal((await call("restore_image", { imageId: secret.id })).isError, false);
  storage.state.down = true;
  const down = await call("view_image", { imageId: secret.id });
  storage.state.down = false;
  assert.match(down.text, /isn't responding/);

  const limited = await token(alice.c, { allowedProjectIds: [alice.projectId] });
  const only = await mcpTool(server.base, limited)<{ images: { id: number }[] }>("list_images", {});
  assert.deepEqual(
    only.data?.images.map((i) => i.id),
    [inProject.id],
  );
  const rest = asToken(server.base, limited);
  assert.equal((await rest("GET", `/api/images/${secret.id}/file`)).status, 404);
  assert.equal((await rest("POST", "/api/images", announced)).status, 403);
  assert.equal((await rest("PATCH", `/api/images/${inProject.id}`, { projectId: null })).status, 403);
});

test("stored bytes go once an image is gone for good, and dev never touches prod's", async () => {
  const dir = mkdtempSync(join(tmpdir(), "a1-images-"));
  const file = join(dir, "todo.db");
  const later = (sql: string) => {
    const db = new DatabaseSync(file);
    db.exec(sql);
    db.close();
  };
  const until = async (done: () => boolean, what: string) => {
    const deadline = Date.now() + 3000;
    while (!done()) {
      assert.ok(Date.now() < deadline, what);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const queued = () => {
    const db = new DatabaseSync(file);
    const rows = db.prepare("SELECT storage_key FROM image_deletions").all().length;
    db.close();
    return rows;
  };
  storage.objects.clear();
  let srv = await startServer(file, storage.env);
  try {
    const alice = await newAccount(srv.base, "img_sweep");
    const trashed = await saveImage(alice.c);
    const kept = await saveImage(alice.c);
    const { id: projectId } = (await alice.c<Project>("POST", "/api/projects", { name: "Doomed" })).body;
    await saveImage(alice.c, { projectId });
    const { body: unfinished } = await alice.c<ImageUpload>("POST", "/api/images", announced);
    await put(unfinished.upload, PNG);
    assert.equal(storage.objects.size, 4);
    await alice.c("DELETE", `/api/images/${trashed.id}`);
    assert.equal((await alice.c("DELETE", `/api/projects/${projectId}`)).status, 204);
    await srv.stop();

    later(`
      UPDATE images SET deleted_at = 1 WHERE id = ${trashed.id};
      UPDATE images SET created_at = 1 WHERE id = ${unfinished.image.id};`);
    srv = await startServer(file, storage.env); // purges both rows; their bytes wait for upload URLs to expire
    await srv.stop();
    assert.equal(queued(), 3, "trash, deleted project and unfinished upload");
    assert.equal(storage.objects.size, 4);

    later("UPDATE image_deletions SET queued_at = 1");
    srv = await startServer(file, storage.env);
    await until(() => storage.objects.size === 1, "the three objects are deleted");
    const back = client(srv.base);
    back.cookie = alice.c.cookie;
    assert.deepEqual(
      (await listOf(back)).map((i) => i.id),
      [kept.id],
    );
    await srv.stop();

    const [mine] = [...storage.objects.keys()];
    assert.match(mine ?? "", /^dev\//, "only the production deployment writes under images/");
    const bytes = storage.objects.get(mine ?? "");
    assert.ok(bytes);
    storage.objects.clear();
    storage.objects.set("images/prod", bytes);
    later(
      "UPDATE images SET storage_key = 'images/prod'; DELETE FROM images; UPDATE image_deletions SET queued_at = 1",
    );
    srv = await startServer(file, storage.env);
    await until(() => queued() === 0, "dev empties its queue");
    assert.equal(storage.objects.size, 1, "but prod's object stays");
  } finally {
    await srv.stop();
    rmSync(dir, { recursive: true });
  }
});
