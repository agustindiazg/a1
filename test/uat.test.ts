import { test } from "node:test";
import assert from "node:assert/strict";
import { createUatGate } from "../server/uat.ts";

test("UAT requires the configured access key everywhere except the health check", () => {
  assert.throws(() => createUatGate(true, undefined), /A1_UAT_KEY/);
  assert.throws(() => createUatGate(true, "short"), /A1_UAT_KEY/);
  const key = "test-key-for-local-use";
  const allow = createUatGate(true, key);
  const auth = "Basic " + Buffer.from(`uat:${key}`).toString("base64");
  assert.equal(allow("GET", "/api/health", undefined), true);
  assert.equal(allow("POST", "/api/health", undefined), false);
  for (const path of ["/links", "/api/links", "/api/events", "/mcp"]) {
    assert.equal(allow("GET", path, undefined), false);
    assert.equal(allow("GET", path, "Basic bm90LWNvcnJlY3Q="), false);
    assert.equal(allow("GET", path, auth), true);
  }
  assert.equal(createUatGate(false, undefined)("GET", "/links", undefined), true);
});
