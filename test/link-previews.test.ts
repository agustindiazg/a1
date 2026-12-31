import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { gzipSync } from "node:zlib";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pageImages, pictureInfo } from "../server/page-image.ts";
import { fetchPublic, isPublicAddress, RefusedError } from "../server/public-fetch.ts";
import type { Project, SavedLink } from "../shared/types.ts";
import { asToken, client, newAccount, newGuest, startServer, subscribe, type Client, type TestServer } from "./helpers.ts";
import { startFakeStorage } from "./fake-storage.ts";

function png(width: number, height: number, padding = 0): Buffer {
  const head = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const size = Buffer.alloc(8);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  return Buffer.concat([head, size, Buffer.alloc(9 + padding)]);
}

// ---------- where a request may go ----------

test("only addresses on the public internet are reachable", () => {
  for (const address of ["8.8.8.8", "104.16.1.1", "2606:4700::1111", "2a00:1450:4003::200e"]) {
    assert.ok(isPublicAddress(address), address);
  }
  const refused = [
    "127.0.0.1", "0.0.0.0", "10.1.2.3", "172.17.0.1", "192.168.1.1", "100.64.0.1", "169.254.169.254", "198.18.0.1", "224.0.0.1", "255.255.255.255",
    "::1", "::", "fe80::1", "fd00::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::7f00:1", "2002:7f00:1::", "2001:0:1::1", "2001:db8::1", "localhost", "",
  ];
  for (const address of refused) assert.ok(!isPublicAddress(address), address);
});

test("a request refuses private hosts, however they're written", async () => {
  const urls = [
    "http://127.0.0.1/", "http://2130706433/", "http://0x7f.1/", "http://[::1]/", "http://[::ffff:7f00:1]/", "http://169.254.169.254/latest/meta-data/",
    "http://localhost/", "https://example.com:8443/", "https://user:pass@example.com/", "ftp://example.com/",
  ];
  for (const url of urls) {
    await assert.rejects(fetchPublic(url, { accept: "*/*", maxBytes: 100, signal: AbortSignal.timeout(2000) }), RefusedError, url);
  }
});

// ---------- reading a page ----------

test("a page's picture comes from its meta tags, as a full address", () => {
  const at = "https://shop.example/lamps/1";
  const read = (html: string) => pageImages(html, at);
  assert.deepEqual(read(`<head><meta property="og:image" content="/a.jpg?w=1&amp;h=2"></head>`), ["https://shop.example/a.jpg?w=1&h=2"]);
  assert.deepEqual(read(`<META content='//cdn.example/b.png' NAME=twitter:image />`), ["https://cdn.example/b.png"]);
  assert.deepEqual(read(`<meta property=og:image content=c.webp><meta property="og:image" content="second.png">`), ["https://shop.example/lamps/c.webp"]);
  assert.deepEqual(read(`<meta name="twitter:image" content="t.png"><meta data-x="a > b" property="og:image" content="o.png">`), [
    "https://shop.example/lamps/o.png",
    "https://shop.example/lamps/t.png",
  ]);
  assert.deepEqual(read(`<meta property="og:title" content="Lamp"><metadata property="og:image" content="x.png"><meta property="og:image">`), []);
  assert.deepEqual(read(`<meta property="og:image" content="http://[bad"><meta property="og:image" content="&#x110000;`), []);
});

test("a hostile page doesn't keep the server busy", () => {
  const started = performance.now();
  for (const piece of ["<meta ", `<meta "`, `<meta a='`, "<meta a=", "<meta" + " ".repeat(50)]) {
    pageImages(piece.repeat(1024 * 1024 / piece.length), "https://example.com/");
  }
  assert.ok(performance.now() - started < 2000);
});

test("a picture's size is read from its bytes", () => {
  assert.deepEqual(pictureInfo(png(1200, 630)), { type: "image/png", width: 1200, height: 630 });

  const segment = (marker: number, data: Buffer) => Buffer.concat([Buffer.from([0xff, marker, 0, data.length + 2]), data]);
  const frame = segment(0xc2, Buffer.from([8, 0x02, 0x76, 0x04, 0xb0, 3])); // 630 high, 1200 wide
  const turned = Buffer.from("Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0", "latin1");
  const jpeg = (...parts: Buffer[]) => Buffer.concat([Buffer.from([0xff, 0xd8]), ...parts]);
  assert.deepEqual(pictureInfo(jpeg(segment(0xe0, Buffer.alloc(14)), segment(0xc4, Buffer.alloc(9)), frame)), { type: "image/jpeg", width: 1200, height: 630 });
  assert.deepEqual(pictureInfo(jpeg(segment(0xe1, turned), frame)), { type: "image/jpeg", width: 630, height: 1200 });

  const webp = (chunk: string, data: number[]) => Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBP" + chunk, "latin1"), Buffer.alloc(4), Buffer.from(data)]);
  assert.deepEqual(pictureInfo(webp("VP8X", [0, 0, 0, 0, 0xaf, 4, 0, 0x75, 2, 0])), { type: "image/webp", width: 1200, height: 630 });
  assert.deepEqual(pictureInfo(webp("VP8 ", [0, 0, 0, 0x9d, 1, 0x2a, 0xb0, 4, 0x76, 2])), { type: "image/webp", width: 1200, height: 630 });
  assert.deepEqual(pictureInfo(webp("VP8L", [0x2f, 0xaf, 0x44, 0x9d, 0])), { type: "image/webp", width: 1200, height: 630 });

  for (const bytes of [Buffer.alloc(0), Buffer.from("<svg/>"), Buffer.from("GIF89a"), png(0, 5), png(10, 10).subarray(0, 18), Buffer.concat([png(1, 1).subarray(0, 12), Buffer.from("JUNK"), Buffer.alloc(20, 1)]), jpeg(), jpeg(frame.subarray(0, 6))]) {
    assert.equal(pictureInfo(bytes), null);
  }
});

// ---------- the whole way: a link is saved, its page is visited, its card gets a picture ----------

const PICTURE = png(1200, 630, 500);
const visits: string[] = [];
let flakyDown = true;
/** Visits to /slow waiting for their answer. */
const slow: (() => void)[] = [];

function page(res: ServerResponse, image: string): void {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Content-Encoding", "gzip");
  res.end(gzipSync(`<!doctype html><meta property="og:image" content="${image}"><p>${"x".repeat(5000)}`));
}

const html = (body: string) => (res: ServerResponse) => void res.setHeader("Content-Type", "text/html").end(body);
const picture = (bytes: Buffer | string) => (res: ServerResponse) => void res.setHeader("Content-Type", "image/png").end(bytes);
const redirect = (to: string) => (res: ServerResponse) => void res.writeHead(302, { Location: to }).end();
const answers: Record<string, (res: ServerResponse) => void> = {
  "/lamp.png": picture(PICTURE),
  "/icon.png": picture(png(32, 32)),
  "/huge.png": picture(png(4000, 4000, 3 * 1024 * 1024)),
  "/svg.png": picture("<svg xmlns='http://www.w3.org/2000/svg'/>"),
  "/moved": redirect("/lamp"),
  "/moved-heavy": redirect("/large.png"),
  "/loop": redirect("/loop"),
  "/inside": redirect("http://169.254.169.254/latest/meta-data/"),
  "/switch": (res) => void res.socket?.end("HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n"),
  "/hang-up": (res) => void res.socket?.destroy(),
  "/vast.png": picture(png(6000, 6000)),
  "/heavy.png": picture(png(1200, 630, 1.9 * 1024 * 1024)),
  "/large.png": picture(png(1200, 600, 1.5 * 1024 * 1024)),
  "/plain": html("<title>Nothing</title>"),
  "/lamp": (res) => page(res, "/lamp.png"),
  "/page-icon": (res) => page(res, "/icon.png"),
  "/page-huge": (res) => page(res, "/huge.png"),
  "/page-vast": (res) => page(res, "/vast.png"),
  "/page-svg": (res) => page(res, "/svg.png"),
  "/page-missing": (res) => page(res, "/missing.png"),
  "/slow": (res) => void slow.push(() => page(res, "/lamp.png")),
  "/flaky": (res) => (flakyDown ? void res.writeHead(503).end() : page(res, "/lamp.png")),
};
const site = createServer((req, res) => {
  const path = req.url ?? "/";
  visits.push(path);
  const answer = answers[path.split("?")[0] ?? ""];
  if (answer) answer(res);
  else res.writeHead(404).end();
});

let storage: Awaited<ReturnType<typeof startFakeStorage>>;
let server: TestServer;
let origin = "";
let dir = "";
let database = "";
const settings = () => ({ ...storage.env, LINK_PREVIEWS: "local" });
before(async () => {
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  const address = site.address();
  assert.ok(address && typeof address === "object");
  origin = `http://127.0.0.1:${address.port}`;
  dir = mkdtempSync(join(tmpdir(), "a1-previews-"));
  database = join(dir, "todo.db");
  storage = await startFakeStorage();
  server = await startServer(database, settings());
});
after(async () => {
  await server.stop();
  storage.stop();
  site.closeAllConnections();
  site.close();
  rmSync(dir, { recursive: true });
});

const save = async (c: Client, path: string, extra: object = {}) => {
  const { status, body } = await c<SavedLink>("POST", "/api/links", { url: origin + path, ...extra });
  assert.equal(status, 201);
  return body;
};
const linkOf = async (c: Client, id: number) => (await c<SavedLink[]>("GET", "/api/links")).body.find((l) => l.id === id);

async function eventually<T>(what: string, read: () => T | Promise<T>): Promise<NonNullable<T>> {
  for (let i = 0; i < 100; i++) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Never happened: ${what}`);
}

function rowOf(path: string) {
  const file = new DatabaseSync(database, { readOnly: true });
  try {
    return file.prepare("SELECT storage_key, attempts, next_try_at FROM link_previews WHERE url = ?").get(origin + path);
  } finally {
    file.close();
  }
}

test("a saved link gets its page's picture, for those who can see the link", async (t) => {
  const alice = await newAccount(server.base, "prev_alice");
  const bob = await newAccount(server.base, "prev_bob");
  const outsider = await newAccount(server.base, "prev_outsider");
  const { id: projectId } = (await alice.c<Project>("POST", "/api/projects", { name: "Casa" })).body;
  assert.equal((await alice.c("POST", `/api/projects/${projectId}/members`, { userId: bob.id })).status, 200);

  const link = await save(alice.c, "/moved", { projectId });
  assert.equal(link.preview, undefined, "saving doesn't wait for the page");
  const stream = await subscribe(server.base, bob.c.cookie);
  t.after(() => stream.close());
  const ready = await eventually("the preview", async () => (await linkOf(bob.c, link.id))?.preview);
  assert.deepEqual([ready.width, ready.height], [1200, 630]);

  const file = await bob.c.fetch(`/api/links/${link.id}/preview`);
  assert.equal(file.status, 200);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), PICTURE);
  assert.equal((await outsider.c("GET", `/api/links/${link.id}/preview`)).status, 404);
  const token = (await alice.c<{ secret: string }>("POST", "/api/tokens", { name: "agent", scopes: ["read"], allowedProjectIds: [projectId] })).body.secret;
  assert.equal((await asToken(server.base, token)("GET", `/api/links/${link.id}/preview`)).status, 200);

  // The same address again: no new visit. Another account gets its own, not a sign that somebody else saved it.
  const visited = visits.length;
  assert.equal((await save(alice.c, "/moved", { projectId })).preview?.id, ready.id);
  assert.equal(visits.length, visited);
  const theirs = await save(outsider.c, "/moved");
  assert.equal(theirs.preview, undefined);
  assert.notEqual((await eventually("their preview", async () => (await linkOf(outsider.c, theirs.id))?.preview)).id, ready.id);
  const mine = (await alice.c<SavedLink>("POST", "/api/links", { url: `${origin}/lamp?private` })).body;
  await eventually("a private preview", async () => (await linkOf(alice.c, mine.id))?.preview);
  const guessed = await save(bob.c, "/lamp?private", { projectId });
  assert.equal(guessed.preview, undefined, "a member can't tell that the project's owner saved it privately");
  assert.equal((await asToken(server.base, token)("GET", `/api/links/${mine.id}/preview`)).status, 404);

  // Another address, another picture, and those who see it hear about it.
  await alice.c("PATCH", `/api/links/${link.id}`, { url: `${origin}/lamp?2` });
  const changed = await eventually("the new preview", async () => (await linkOf(alice.c, link.id))?.preview);
  assert.notEqual(changed.id, ready.id);
  await stream.next("links-changed");
  assert.equal((await alice.c("GET", `/api/links/${link.id}/preview?v=${ready.id}`)).status, 404, "never the new picture as if it were the old");
  assert.equal((await alice.c.fetch(`/api/links/${link.id}/preview?v=${changed.id}`)).status, 200);

  // The project changes hands, picture included.
  assert.equal((await alice.c("PATCH", `/api/projects/${projectId}/owner`, { userId: bob.id })).status, 200);
  assert.equal((await linkOf(bob.c, link.id))?.preview?.id, changed.id);
});

test("pages without a picture worth showing leave the link without one, and aren't visited again", async () => {
  const { c } = await newAccount(server.base, "prev_none");
  for (const path of ["/plain", "/missing", "/loop", "/inside", "/switch", "/page-icon", "/page-huge", "/page-vast", "/page-svg", "/page-missing"]) {
    const link = await save(c, path);
    const row = await eventually(path, () => rowOf(path));
    assert.deepEqual([row["storage_key"], row["next_try_at"]], [null, null], path);
    assert.equal((await linkOf(c, link.id))?.preview, undefined);
    assert.equal((await c("GET", `/api/links/${link.id}/preview`)).status, 404);
  }
  const direct = await save(c, "/lamp.png");
  await eventually("a link to a picture shows that picture", async () => (await linkOf(c, direct.id))?.preview);
  const moved = await save(c, "/moved-heavy");
  await eventually("one too large for a page, after a redirect", async () => (await linkOf(c, moved.id))?.preview);
});

test("a guest's previews stop at their limit, and don't hold up anyone else's", async () => {
  const guest = await newGuest(server.base);
  for (let i = 0; i < 6; i++) await save(guest.c, `/heavy.png?${i}`);
  const kept = async () => (await guest.c<SavedLink[]>("GET", "/api/links")).body.filter((l) => l.preview).length;
  const last = await eventually("the one over the limit", () => [0, 1, 2, 3, 4, 5].map((i) => rowOf(`/heavy.png?${i}`)).find((row) => row && row["storage_key"] === null));
  assert.equal(await kept(), 5);
  assert.equal(new Set(visits.filter((path) => path.startsWith("/heavy.png"))).size, 5, "the last one isn't even visited");
  assert.ok(Number(last["next_try_at"]) > Date.now() + 60 * 60_000, "tried again when there may be room");
  const { c } = await newAccount(server.base, "prev_after_guest");
  const link = await save(c, "/lamp?after");
  await eventually("somebody else's preview", async () => (await linkOf(c, link.id))?.preview);
});

test("a project that changes hands during a visit keeps one picture, and no stray bytes", async () => {
  const from = await newAccount(server.base, "prev_from");
  const to = await newAccount(server.base, "prev_to");
  const { id: projectId } = (await from.c<Project>("POST", "/api/projects", { name: "Moving" })).body;
  assert.equal((await from.c("POST", `/api/projects/${projectId}/members`, { userId: to.id })).status, 200);
  const link = await save(from.c, "/slow", { projectId });
  await eventually("the first visit", () => slow.length === 1);
  assert.equal((await from.c("PATCH", `/api/projects/${projectId}/owner`, { userId: to.id })).status, 200);
  await save(to.c, "/slow", { projectId }); // the new owner's turn
  await eventually("the second visit", () => slow.length === 2);
  slow[0]?.();
  const first = await eventually("the picture", async () => (await linkOf(to.c, link.id))?.preview);
  const key = String(rowOf("/slow")?.["storage_key"]);
  const uploads = storage.objects.size;
  slow[1]?.();
  await eventually("the second upload", () => storage.objects.size === uploads + 1);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal((await linkOf(to.c, link.id))?.preview?.id, first.id);
  assert.equal(rowOf("/slow")?.["storage_key"], key);
  const file = new DatabaseSync(database, { readOnly: true });
  const queued = file.prepare("SELECT storage_key FROM image_deletions").all().map((row) => row["storage_key"]);
  file.close();
  const [extra] = [...storage.objects.keys()].slice(-1);
  assert.ok(extra !== key && queued.includes(extra ?? ""), "the unused upload is deleted later");
});

test("a picture that no longer fits after the visit isn't stored", async () => {
  const { c } = await newAccount(server.base, "prev_full");
  const visit = slow.length;
  await save(c, "/slow?full");
  await eventually("the visit", () => slow.length === visit + 1);
  const uploads = storage.objects.size;
  // Meanwhile, other previews on their way take the space that was left.
  const file = new DatabaseSync(database);
  file.prepare("INSERT INTO image_deletions (storage_key, bytes, queued_at) VALUES ('dev/previews/filler', ?, ?)").run(1024 ** 3, Date.now());
  slow[visit]?.();
  const row = await eventually("an answer", () => rowOf("/slow?full")).finally(() => {
    file.exec("DELETE FROM image_deletions WHERE storage_key = 'dev/previews/filler'");
    file.close();
  });
  assert.equal(row["storage_key"], null);
  assert.equal(row["attempts"], 0);
  assert.ok(Number(row["next_try_at"]) > Date.now() + 60 * 60_000);
  assert.equal(storage.objects.size, uploads);
});

test("a site or storage that's down is tried again later, and bytes nobody uses are deleted", async () => {
  const { c, username } = await newAccount(server.base, "prev_retry");
  await save(c, "/hang-up");
  assert.ok((await eventually("a connection closed without an answer", () => rowOf("/hang-up")))["next_try_at"]);
  const link = await save(c, "/flaky");
  const row = await eventually("the first try", () => rowOf("/flaky"));
  assert.equal(row["attempts"], 1);
  assert.ok(Number(row["next_try_at"]) > Date.now() + 30 * 60_000);
  storage.state.down = true;
  await save(c, "/lamp?down");
  assert.equal((await eventually("storage down", () => rowOf("/lamp?down")))["attempts"], 1);
  storage.state.down = false;

  // An hour later, after a restart: the link that waited gets its picture.
  await server.stop();
  flakyDown = false;
  const file = new DatabaseSync(database);
  file.exec("UPDATE link_previews SET next_try_at = 1 WHERE next_try_at IS NOT NULL");
  // A link from before previews existed, and one deleted for good.
  file.prepare("INSERT INTO links (owner_id, url, title, created_at) SELECT id, ?, 'Old', 1 FROM users WHERE username = ?").run(`${origin}/lamp?old`, username);
  const unused = String(rowOf("/lamp.png")?.["storage_key"]);
  assert.ok(storage.objects.has(unused));
  file.prepare("DELETE FROM links WHERE url = ?").run(`${origin}/lamp.png`);
  file.close();
  server = await startServer(database, settings());
  const back = client(server.base); // it listens on another port now
  back.cookie = c.cookie;
  await eventually("the retried preview", async () => (await linkOf(back, link.id))?.preview);
  await eventually("the old link's preview", () => rowOf("/lamp?old")?.["storage_key"]);
  assert.equal(rowOf("/lamp.png"), undefined);

  await server.stop();
  const later = new DatabaseSync(database);
  assert.equal(later.prepare("UPDATE image_deletions SET queued_at = 1 WHERE storage_key = ?").run(unused).changes, 1);
  later.close();
  server = await startServer(database, settings());
  await eventually("the bytes are gone", () => !storage.objects.has(unused));
});
