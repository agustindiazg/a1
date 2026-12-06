import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { devIndexHtml, devManifest } from "../server/app-env.ts";

test("the dev deployment tags the page and gives the PWA its own name and icon", () => {
  const html = devIndexHtml(readFileSync("web/index.html", "utf8"));
  assert.match(html, /<html data-env="dev" lang="en">/);
  assert.match(html, /name="apple-mobile-web-app-title" content="A1 Dev"/);
  assert.match(html, /<link rel="icon" href="\/icon-dev.svg"/);
  assert.match(html, /<link rel="apple-touch-icon" href="\/icon-dev.svg"/);
  assert.doesNotMatch(html, /href="\/icon.svg"/);

  const manifest = JSON.parse(devManifest(readFileSync("web/public/manifest.webmanifest", "utf8")));
  assert.equal(manifest.name, "A1 Dev");
  assert.equal(manifest.short_name, "A1 Dev");
  assert.deepEqual(manifest.icons.map((i: { src: string }) => i.src), ["/icon-dev.svg"]);
  assert.equal(manifest.start_url, "/");
});
