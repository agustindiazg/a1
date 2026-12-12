// Characterization of MCP list paging and create_note idempotency (notes and links share pageOf).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mcpTool, newAccount, startServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
before(async () => {
  srv = await startServer();
});
after(() => srv.stop());

type Page = { total: number; offset: number; nextOffset: number | null };

async function checkPaging(tool: ReturnType<typeof mcpTool>, name: string, key: string, projectId: number) {
  const page = async (args: Record<string, number>) => {
    const res = await tool<Page & Record<string, unknown[]>>(name, { projectId, limit: 2, ...args });
    assert.ok(res.data, res.text);
    return { keys: Object.keys(res.data), count: res.data[key]?.length, total: res.data.total, offset: res.data.offset, next: res.data.nextOffset };
  };
  const first = await page({});
  assert.deepEqual(first.keys, [key, "total", "offset", "nextOffset"]);
  assert.deepEqual([first.count, first.total, first.offset, first.next], [2, 3, 0, 2]);
  const last = await page({ offset: 2 });
  assert.deepEqual([last.count, last.offset, last.next], [1, 2, null]);
  const past = await page({ offset: 9 });
  assert.deepEqual([past.count, past.next], [0, null]);
}

test("list_notes and list_links page with total/offset/nextOffset, in that key order", async () => {
  const a = await newAccount(srv.base, "paging_a");
  const tok = await a.c<{ secret: string }>("POST", "/api/tokens", { name: "Agent", scopes: ["read", "notes:write"] });
  const tool = mcpTool(srv.base, tok.body.secret);
  for (const title of ["One", "Two", "Three"]) {
    assert.equal((await tool("create_note", { projectId: a.projectId, title })).isError, false);
  }
  const saved = await tool("save_links", { projectId: a.projectId, links: [{ url: "https://a.example" }, { url: "https://b.example" }, { url: "https://c.example" }] });
  assert.equal(saved.isError, false, saved.text);

  await checkPaging(tool, "list_notes", "notes", a.projectId);
  await checkPaging(tool, "list_links", "links", a.projectId);
});

test("create_note with the same idempotencyKey returns the first note, until it is deleted", async () => {
  const a = await newAccount(srv.base, "paging_idem");
  const tok = await a.c<{ secret: string }>("POST", "/api/tokens", { name: "Agent", scopes: ["read", "notes:write"] });
  const tool = mcpTool(srv.base, tok.body.secret);
  type Created = { note: { id: number }; deduplicated: boolean };
  const first = await tool<Created>("create_note", { projectId: a.projectId, title: "Once", idempotencyKey: "k1" });
  const again = await tool<Created>("create_note", { projectId: a.projectId, title: "Once", idempotencyKey: "k1" });
  assert.ok(first.data && again.data, again.text);
  assert.equal(again.data.deduplicated, true);
  assert.equal(again.data.note.id, first.data.note.id);
  assert.equal((await tool("delete_note", { noteId: first.data.note.id })).isError, false);
  const afterDelete = await tool<Created>("create_note", { projectId: a.projectId, title: "Once", idempotencyKey: "k1" });
  assert.ok(afterDelete.data, afterDelete.text);
  assert.equal(afterDelete.data.deduplicated, false);
  assert.notEqual(afterDelete.data.note.id, first.data.note.id);
});
