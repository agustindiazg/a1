import { test } from "node:test";
import assert from "node:assert/strict";

// server/db.ts opens DATABASE_PATH on import, so point it at memory before loading the modules.
process.env["DATABASE_PATH"] = ":memory:";
const { db } = await import("../server/db.ts");
const { buildPushPayload } = await import("../server/push.ts");

test("push notifications name the actor by display name (fallback @username) and use their photo as the icon", () => {
  const now = Date.now();
  db.prepare("INSERT INTO users (id, username, password_hash, created_at) VALUES (1, 'ana', '', ?)").run(now);
  db.prepare("INSERT INTO users (id, username, password_hash, created_at, display_name) VALUES (2, 'ben', '', ?, 'Ben B.')").run(now);
  db.prepare("INSERT INTO avatars (user_id, image, mime, version) VALUES (2, ?, 'image/png', 42)").run(new Uint8Array([1]));

  assert.deepEqual(buildPushPayload(7, 1, { action: "added to", projectName: "Groceries", body: "Milk" }), {
    title: "@ana added to Groceries",
    body: "Milk",
    projectId: 7,
  });
  assert.deepEqual(buildPushPayload(7, 2, { action: "completed in", projectName: "Groceries", body: "Milk" }), {
    title: "Ben B. (@ben) completed in Groceries",
    body: "Milk",
    projectId: 7,
    icon: "/api/users/2/avatar?v=42",
  });
});
