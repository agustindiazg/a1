// Makes the thumbnails of images saved before the apps did. It scales them here, with the Mac's `sips`, and stores
// them through server/image-thumbnails.ts. Safe to repeat: it only asks for the ones still missing.
//   npm run images:thumbnails -- <how to run node next to the server>
// See "Image storage" in deploy/README.md.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRecord } from "../shared/decode.ts";
import type { MissingThumbnail } from "../server/image-thumbnails.ts";

const [program, ...args] = process.argv.slice(2);
if (!program) throw new Error("Say how to run node next to the server, for example: npm run images:thumbnails -- node");
const server = (command: string[], input?: Buffer) =>
  execFileSync(program, [...args, "server/image-thumbnails.ts", ...command], {
    input,
    stdio: ["pipe", "pipe", "inherit"],
    maxBuffer: 64 * 1024 * 1024,
  });

function parse(json: string): MissingThumbnail[] {
  const list: unknown = JSON.parse(json);
  if (!Array.isArray(list)) throw new Error("Expected a list of images");
  return list.map((item: unknown) => {
    const { id, url, longSide } = isRecord(item) ? item : {};
    if (typeof id !== "number" || typeof url !== "string" || typeof longSide !== "number")
      throw new Error("Unexpected image");
    return { id, url, longSide };
  });
}

const folder = mkdtempSync(join(tmpdir(), "a1-thumbnails-"));

async function makeThumbnail({ id, url, longSide }: MissingThumbnail): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Storage answered ${res.status}`);
  const [from, to] = [join(folder, "picture"), join(folder, "thumbnail.jpg")];
  writeFileSync(from, Buffer.from(await res.arrayBuffer()));
  const scale = ["-s", "format", "jpeg", "-s", "formatOptions", "80", "-Z", String(longSide), from, "--out", to];
  execFileSync("/usr/bin/sips", scale, { stdio: "ignore" });
  const thumbnail = readFileSync(to);
  server(["add", String(id)], thumbnail);
  console.log(`${id}: ${Math.round(thumbnail.length / 1024)} KB`);
}

let failed = 0;
try {
  const images = parse(server(["list"]).toString());
  console.log(`${images.length} images without a thumbnail`);
  for (const image of images) {
    await makeThumbnail(image).catch((err: unknown) => {
      failed++;
      console.error(`${image.id}: ${err instanceof Error ? err.message : String(err)}`);
    });
  }
} finally {
  rmSync(folder, { recursive: true });
}
if (failed > 0) {
  console.error(`${failed} failed. Run it again to retry them`);
  process.exitCode = 1;
}
