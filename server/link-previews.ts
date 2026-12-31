// The picture on a saved link's card. In the background, the server opens each saved address, takes the picture the
// page offers and keeps a copy in object storage, so opening A1 never tells those sites who is looking.
// One row per address, shared by every link to it. Links saved before this existed get theirs the same way.
import { randomBytes } from "node:crypto";
import type { LinkPreview } from "../shared/types.ts";
import { env } from "./app-env.ts";
import { all, db, one, tx } from "./db.ts";
import { hasRoomFor, STORAGE_PREFIX } from "./images.ts";
import { pageImages, pictureInfo, type PictureInfo } from "./page-image.ts";
import { fetchPublic, RefusedError } from "./public-fetch.ts";
import { putObject, storageConfigured } from "./storage.ts";

/** LINK_PREVIEWS=0: this server doesn't visit the links people save. */
const ENABLED = env("LINK_PREVIEWS") !== "0";
const MB = 1024 * 1024;
const PAGE_MAX_BYTES = MB;
const PICTURE_MAX_BYTES = 2 * MB;
/** All previews together. They share the bucket with people's own images, which must not run out of room. */
const TOTAL_MAX_BYTES = 1024 * MB;
/** Smaller ones are icons and tracking pixels. */
const MIN_SIDE = 100;
const TIMEOUT_MS = 10_000;
const AT_ONCE = 3;
/** A site that doesn't answer is tried again after these waits, then left without a picture. */
const RETRY_AFTER_MS = [60 * 60_000, 24 * 60 * 60_000];

type PreviewRow = { id: number; url: string; storage_key: string | null; width: number | null; height: number | null };
type Picture = PictureInfo & { bytes: Buffer };

const q = {
  byUrl: db.prepare("SELECT id, url, storage_key, width, height FROM link_previews WHERE url = ?"),
  /** Addresses without an answer yet, or due for another try, the latest saved first. */
  pending: db.prepare(`
    SELECT l.url, COALESCE(p.attempts, 0) AS attempts
    FROM links l LEFT JOIN link_previews p ON p.url = l.url
    WHERE l.deleted_at IS NULL AND (p.id IS NULL OR p.next_try_at <= ?)
    GROUP BY l.url ORDER BY MAX(l.id) DESC LIMIT ?`),
  save: db.prepare(`
    INSERT INTO link_previews (url, storage_key, bytes, width, height, attempts, next_try_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (url) DO UPDATE SET storage_key = excluded.storage_key, bytes = excluded.bytes, width = excluded.width,
      height = excluded.height, attempts = excluded.attempts, next_try_at = excluded.next_try_at, updated_at = excluded.updated_at`),
  used: db.prepare("SELECT COALESCE(SUM(bytes), 0) AS n FROM link_previews"),
  queueDeletion: db.prepare("INSERT INTO image_deletions (storage_key, bytes, queued_at) VALUES (?, ?, ?)"),
  keep: db.prepare("DELETE FROM image_deletions WHERE storage_key = ?"),
  purge: db.prepare("DELETE FROM link_previews WHERE NOT EXISTS (SELECT 1 FROM links l WHERE l.url = link_previews.url)"),
};

export function previewOf(url: string): LinkPreview | null {
  const row = one<PreviewRow>(q.byUrl, url);
  return row?.storage_key && row.width && row.height ? { id: row.id, width: row.width, height: row.height } : null;
}

export function previewKey(url: string): string | null {
  return one<PreviewRow>(q.byUrl, url)?.storage_key ?? null;
}

/** Drops the previews of addresses nobody has saved anymore. A trigger queues their bytes for deletion. */
export function purgeLinkPreviews(): void {
  q.purge.run();
}

async function download(address: string): Promise<Picture | null> {
  const file = await fetchPublic(address, { accept: "image/webp,image/png,image/jpeg", maxBytes: PICTURE_MAX_BYTES, timeoutMs: TIMEOUT_MS });
  return file.cut ? null : asPicture(file.body);
}

function asPicture(bytes: Buffer): Picture | null {
  const info = pictureInfo(bytes);
  return info && Math.min(info.width, info.height) >= MIN_SIDE ? { ...info, bytes } : null;
}

/** The picture for an address: the page's own, or the file itself when the link is to a picture. */
async function findPicture(url: string): Promise<Picture | null> {
  // A page is read up to its first MB. A picture may be larger, so a cut one is asked for again whole.
  const page = await fetchPublic(url, { accept: "text/html,application/xhtml+xml,image/*;q=0.8", maxBytes: PAGE_MAX_BYTES, timeoutMs: TIMEOUT_MS });
  if (page.contentType.startsWith("image/")) return page.cut ? download(url) : asPicture(page.body);
  if (!/^(text\/html|application\/xhtml\+xml)\b/.test(page.contentType)) return null;
  let failure: Error | null = null;
  for (const address of pageImages(page.body.toString("utf8"), page.url)) {
    try {
      const picture = await download(address);
      if (picture) return picture;
    } catch (err) {
      if (!(err instanceof RefusedError)) failure = err instanceof Error ? err : new Error(String(err));
    }
  }
  if (failure) throw failure;
  return null;
}

function saveWithout(url: string, attempts: number, nextTryAt: number | null): void {
  q.save.run(url, null, 0, null, null, attempts, nextTryAt, Date.now());
}

async function store(url: string, picture: Picture): Promise<boolean> {
  const size = picture.bytes.length;
  if ((one<{ n: number }>(q.used)?.n ?? 0) + size > TOTAL_MAX_BYTES || !hasRoomFor(size)) return false;
  const key = `${STORAGE_PREFIX}previews/${randomBytes(24).toString("hex")}`;
  // Queued for deletion until its row exists: if the server stops halfway, the sweep takes the bytes away.
  q.queueDeletion.run(key, size, Date.now());
  await putObject(key, { contentType: picture.type, body: picture.bytes });
  tx(() => {
    q.save.run(url, key, size, picture.width, picture.height, 0, null, Date.now());
    q.keep.run(key);
  });
  return true;
}

export class LinkPreviews {
  private readonly onReady: (url: string) => void;
  private readonly onError: (err: unknown) => void;
  private readonly busy = new Set<string>();
  private waking = false;

  constructor(onReady: (url: string) => void, onError: (err: unknown) => void) {
    this.onReady = onReady;
    this.onError = onError;
  }

  /** Looks for links without a picture, once the current request is done. Call it whenever one is saved. */
  wake(): void {
    if (this.waking || !ENABLED || !storageConfigured()) return;
    this.waking = true;
    setImmediate(() => {
      this.waking = false;
      this.start();
    });
  }

  private start(): void {
    const free = AT_ONCE - this.busy.size;
    if (free <= 0) return;
    const due = all<{ url: string; attempts: number }>(q.pending, Date.now(), AT_ONCE + this.busy.size);
    for (const { url, attempts } of due.filter((row) => !this.busy.has(row.url)).slice(0, free)) {
      this.busy.add(url);
      this.fetch(url, attempts)
        .then(() => {
          this.busy.delete(url);
          this.wake();
        })
        // The database didn't take the answer. It stays busy, so it isn't asked for over and over until a restart.
        .catch(this.onError);
    }
  }

  /** Always leaves a row, so an address is never asked for in a loop. */
  private async fetch(url: string, attempts: number): Promise<void> {
    try {
      const picture = await findPicture(url);
      if (picture && (await store(url, picture))) this.onReady(url);
      else saveWithout(url, attempts, null);
    } catch (err) {
      const wait = err instanceof RefusedError ? undefined : RETRY_AFTER_MS[attempts];
      saveWithout(url, attempts + 1, wait === undefined ? null : Date.now() + wait);
    }
  }
}
