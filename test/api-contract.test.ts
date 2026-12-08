// API contract: every endpoint and live event the iOS/macOS apps use (read from their Swift sources),
// exercised against a real server with the bodies the apps send, and held to a committed snapshot of
// request and response *shapes* (field names and JSON types; ids, timestamps and tokens don't show).
// Renaming, removing, retyping or adding a field the apps see fails here until the snapshot is
// regenerated on purpose: A1_UPDATE_CONTRACT=1 node --test test/api-contract.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { runContract, type Contract } from "./contract/run.ts";
import { routeKey } from "./contract/recorder.ts";
import { merge, shapeOf } from "./contract/shape.ts";
import { routeOf, swiftEndpoints, swiftEvents } from "./contract/swift-api.ts";

const GOLDEN = new URL("contract/api-contract.json", import.meta.url);

function golden(): Contract {
  // The committed file is the contract; a JSON.parse result is checked field by field below.
  const parsed: unknown = JSON.parse(readFileSync(GOLDEN, "utf8"));
  assert.ok(typeof parsed === "object" && parsed !== null && "endpoints" in parsed && "events" in parsed, "api-contract.json: { endpoints, events }");
  return { endpoints: Object(parsed.endpoints), events: Object(parsed.events) };
}

test("API contract: the server still speaks the shapes the Swift apps decode", { timeout: 60_000 }, async () => {
  const actual = await runContract();
  const failed = Object.entries(actual.endpoints).flatMap(([key, calls]) => calls.filter((c) => c.status >= 400).map((c) => `${key} → ${c.status}`));
  assert.deepEqual(failed, [], "every scenario request succeeds, as the app's would");
  assert.deepEqual(Object.keys(actual.endpoints), await swiftEndpoints(), "one scenario per endpoint the Swift apps call (test/contract/scenarios-*.ts)");
  assert.deepEqual(Object.keys(actual.events), await swiftEvents(), "every event the Swift apps decode, seen live");
  if (process.env["A1_UPDATE_CONTRACT"] === "1") writeFileSync(GOLDEN, `${JSON.stringify(actual, null, 2)}\n`);
  assert.deepEqual(actual, JSON.parse(JSON.stringify(golden())), "a shape changed: if on purpose (and the apps handle it), regenerate with A1_UPDATE_CONTRACT=1");
});

test("contract shapes: values erased, structure kept", () => {
  assert.deepEqual(shapeOf({ id: 7, at: 1765000000000, token: "a1_x", tags: [], cover: null }), { at: "number", cover: "null", id: "number", tags: [], token: "string" });
  assert.deepEqual(shapeOf({ 12: { muted: true }, 40: { muted: false } }), { "<id>": { muted: "boolean" } }, "id-keyed maps collapse");
  assert.deepEqual(shapeOf([{ a: 1 }, { a: null, b: "x" }]), [{ a: "null | number", b: "absent | string" }], "array elements merge");
  assert.deepEqual(merge(merge("null", { a: "number" }), { b: "string" }), { anyOf: ["null", { a: "absent | number", b: "absent | string" }] }, "one alternative per kind");
  assert.deepEqual(routeKey("DELETE", "/api/projects/3/members/9?transferTo=4"), "DELETE /api/projects/:id/members/:id");
  assert.equal(routeOf("/api/projects/\\(projectId)/members/\\(userId)\\(suffix)"), "/api/projects/:id/members/:id");
});
