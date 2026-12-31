// Gives thumbnails to images saved before the apps made them. The server can't scale pictures (it runs without
// dependencies), so scripts/backfill-image-thumbnails.ts does that on a Mac and runs this inside the container:
//   node server/image-thumbnails.ts list [id]  the next images without one (after that id), as JSON, with URLs to
//                                              download them: a few at a time, as the URLs expire
//   node server/image-thumbnails.ts add <id>   stores the JPEG that comes in standard input
import { buffer } from "node:stream/consumers";
import { scaledSize, THUMBNAIL_MAX_BYTES, THUMBNAIL_SIDE } from "../shared/images.ts";
import { all, db, tx } from "./db.ts";
import { hasRoomFor, newThumbnailKey, STORAGE_PREFIX, THUMBNAIL_TYPE, type ImageRow } from "./images.ts";
import { putObject, readUrl } from "./storage.ts";
import { matchesMagic } from "./validation.ts";

/** `longSide` is the size to scale it to. */
export type MissingThumbnail = { id: number; url: string; longSide: number };

const BATCH = 25;

function missing(after: number): MissingThumbnail[] {
  const rows = all<ImageRow>(
    db.prepare("SELECT * FROM images WHERE ready = 1 AND deleted_at IS NULL AND thumb_key IS NULL AND id > ? ORDER BY id"),
    after,
  );
  const large = rows.flatMap((row) => {
    const { width, height } = scaledSize(row.width, row.height, THUMBNAIL_SIDE);
    // Dev has rows copied from prod, whose pictures it doesn't have.
    if ((width >= row.width && height >= row.height) || !row.storage_key.startsWith(STORAGE_PREFIX)) return [];
    return [{ row, longSide: Math.max(width, height) }];
  });
  return large.slice(0, BATCH).map(({ row, longSide }) => ({ id: row.id, url: readUrl(row.storage_key), longSide }));
}

async function add(id: number, body: Buffer): Promise<void> {
  if (!matchesMagic(THUMBNAIL_TYPE, body) || body.length > THUMBNAIL_MAX_BYTES) {
    throw new Error(`Expected a JPEG up to ${THUMBNAIL_MAX_BYTES / 1024} KB in standard input`);
  }
  if (!hasRoomFor(body.length)) throw new Error("Image storage is full");
  const key = newThumbnailKey();
  // Queued for deletion until the image has it, so stopping halfway leaves nothing behind.
  db.prepare("INSERT INTO image_deletions (storage_key, bytes, queued_at) VALUES (?, ?, ?)").run(
    key,
    body.length,
    Date.now(),
  );
  await putObject(key, { contentType: THUMBNAIL_TYPE, body });
  tx(() => {
    const set = db.prepare("UPDATE images SET thumb_key = ?, thumb_bytes = ? WHERE id = ? AND thumb_key IS NULL");
    if (set.run(key, body.length, id).changes !== 1) throw new Error(`Image ${id} is gone or already has a thumbnail`);
    db.prepare("DELETE FROM image_deletions WHERE storage_key = ?").run(key);
  });
}

const [command, id] = process.argv.slice(2);
if (command === "list") process.stdout.write(JSON.stringify(missing(Number(id ?? 0))));
else if (command === "add" && Number(id) > 0) await add(Number(id), await buffer(process.stdin));
else throw new Error("Usage: image-thumbnails.ts list [id] | add <id>");
