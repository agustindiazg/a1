import assert from "node:assert/strict";
import test from "node:test";
import { isAndroidBrowser } from "../web/src/lib/mobile-platform.ts";

test("uses Android styling with either browser platform hints or the Android UA", () => {
  assert.equal(isAndroidBrowser({ userAgentData: { platform: "Android" } }), true);
  assert.equal(isAndroidBrowser({ userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/135 Mobile Safari/537.36" }), true);
  assert.equal(isAndroidBrowser({ userAgent: "Mozilla/5.0 (Android 14; Mobile; rv:135.0) Gecko/135 Firefox/135" }), true);
});

test("keeps the default styling for iOS, desktop, and unknown platforms", () => {
  assert.equal(isAndroidBrowser({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)" }), false);
  assert.equal(isAndroidBrowser({ userAgentData: { platform: "Windows" }, userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" }), false);
  assert.equal(isAndroidBrowser({}), false);
});
