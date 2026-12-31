// The picture on a saved link's card. In the background, the server opens each saved address, takes the picture the
// page offers and keeps a copy in object storage, so opening A1 never tells those sites who is looking.
// Each account has its own, never another's: one appearing at once would tell that somebody else saved the address.
// A link counts for its owner, or for its project's. Links saved before this existed get theirs the same way.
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
const ACCOUNT_MAX_BYTES = 100 * MB;
const GUEST_MAX_BYTES = 10 * MB;
/** Smaller ones are icons and tracking pixels. */
const MIN_SIDE = 100;
/** A small file can hold a huge picture, which would use up the memory of the device that shows it. */
const MAX_PIXELS = 25_000_000;
/** For the page and its picture together. */
const TIMEOUT_MS = 15_000;
/** Never two for the same account, so slow sites only hold up whoever saved them. */
const AT_ONCE = 3;
const DAY_MS = 24 * 60 * 60_000;
/** A site that doesn't answer is tried again after these waits, then left without a picture. */
const RETRY_AFTER_MS = [60 * 60_000, DAY_MS];

type PreviewRow = { id: number; storage_key: string | null; width: number | null; height: number | null };
type LinkPlace = { url: string; owner_id: number | null; project_id: number | null };
type Pending = { account: number; url: string; attempts: number };
type Picture = PictureInfo & { bytes: Buffer };

const q = {
  ofLink: db.prepare(`
    SELECT id, storage_key, width, height FROM link_previews
    WHERE url = ? AND account_id = COALESCE(?, (SELECT owner_id FROM projects WHERE id = ?))`),
  /** Each account's latest link without an answer yet, or due for another try. In any order: nobody goes first. */
  pending: db.prepare(`
    SELECT account, url, attempts FROM (
      SELECT COALESCE(l.owner_id, pr.owner_id) AS account, l.url, COALESCE(p.attempts, 0) AS attempts, MAX(l.id)
      FROM links l LEFT JOIN projects pr ON pr.id = l.project_id
        LEFT JOIN link_previews p ON p.url = l.url AND p.account_id = COALESCE(l.owner_id, pr.owner_id)
      WHERE l.deleted_at IS NULL AND (p.id IS NULL OR p.next_try_at <= ?)
      GROUP BY account
    ) ORDER BY random()`),
  save: db.prepare(`
    INSERT INTO link_previews (account_id, url, storage_key, bytes, width, height, attempts, next_try_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (account_id, url) DO UPDATE SET storage_key = excluded.storage_key, bytes = excluded.bytes, width = excluded.width,
      height = excluded.height, attempts = excluded.attempts, next_try_at = excluded.next_try_at, updated_at = excluded.updated_at`),
  used: db.prepare(`
    SELECT COALESCE(SUM(bytes), 0) AS total, COALESCE(SUM(bytes) FILTER (WHERE account_id = ?1), 0) AS mine,
      (SELECT is_guest FROM users WHERE id = ?1) AS guest
    FROM link_previews`),
  queueDeletion: db.prepare("INSERT INTO image_deletions (storage_key, bytes, queued_at) VALUES (?, ?, ?)"),
  keep: db.prepare("DELETE FROM image_deletions WHERE storage_key = ?"),
  purge: db.prepare(`
    DELETE FROM link_previews WHERE NOT EXISTS (
      SELECT 1 FROM links l LEFT JOIN projects p ON p.id = l.project_id
      WHERE l.url = link_previews.url AND COALESCE(l.owner_id, p.owner_id) = link_previews.account_id)`),
};

const rowOf = (link: LinkPlace) => one<PreviewRow>(q.ofLink, link.url, link.owner_id, link.project_id);

export function previewOf(link: LinkPlace): LinkPreview | null {
  const row = rowOf(link);
  return row?.storage_key && row.width && row.height ? { id: row.id, width: row.width, height: row.height } : null;
}

export function previewKey(link: LinkPlace): string | null {
  return rowOf(link)?.storage_key ?? null;
}

/** Drops the previews of addresses their account has no links to anymore. A trigger queues their bytes for deletion. */
export function purgeLinkPreviews(): void {
  q.purge.run();
}

async function download(address: string, signal: AbortSignal): Promise<Picture | null> {
  const file = await fetchPublic(address, { accept: "image/webp,image/png,image/jpeg", maxBytes: PICTURE_MAX_BYTES, signal });
  return file.cut ? null : asPicture(file.body);
}

function asPicture(bytes: Buffer): Picture | null {
  const info = pictureInfo(bytes);
  if (!info || Math.min(info.width, info.height) < MIN_SIDE || info.width * info.height > MAX_PIXELS) return null;
  return { ...info, bytes };
}

/** The picture for an address: the page's own, or the file itself when the link is to a picture. */
async function findPicture(url: string): Promise<Picture | null> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  // A page is read up to its first MB. A picture may be larger, so a cut one is asked for again whole.
  const page = await fetchPublic(url, { accept: "text/html,application/xhtml+xml,image/*;q=0.8", maxBytes: PAGE_MAX_BYTES, signal });
  if (page.contentType.startsWith("image/")) return page.cut ? download(url, signal) : asPicture(page.body);
  if (!/^(text\/html|application\/xhtml\+xml)\b/.test(page.contentType)) return null;
  let failure: Error | null = null;
  for (const address of pageImages(page.body.toString("utf8"), page.url)) {
    try {
      const picture = await download(address, signal);
      if (picture) return picture;
    } catch (err) {
      if (!(err instanceof RefusedError)) failure = err instanceof Error ? err : new Error(String(err));
    }
  }
  if (failure) throw failure;
  return null;
}

function saveWithout({ account, url }: Pending, attempts: number, nextTryAt: number | null): void {
  q.save.run(account, url, null, 0, null, null, attempts, nextTryAt, Date.now());
}

function hasRoom(account: number, bytes: number): boolean {
  const used = one<{ total: number; mine: number; guest: 0 | 1 | null }>(q.used, account);
  if (!used) return false;
  return used.total + bytes <= TOTAL_MAX_BYTES && used.mine + bytes <= (used.guest ? GUEST_MAX_BYTES : ACCOUNT_MAX_BYTES) && hasRoomFor(bytes);
}

async function store({ account, url }: Pending, picture: Picture): Promise<void> {
  const size = picture.bytes.length;
  const key = `${STORAGE_PREFIX}previews/${randomBytes(24).toString("hex")}`;
  // Queued for deletion until its row exists: if the server stops halfway, the sweep takes the bytes away.
  q.queueDeletion.run(key, size, Date.now());
  await putObject(key, { contentType: picture.type, body: picture.bytes });
  tx(() => {
    q.save.run(account, url, key, size, picture.width, picture.height, 0, null, Date.now());
    q.keep.run(key);
  });
}

/** Whether the link has a picture now. Without one it still leaves a row, so an address is never asked for in a loop. */
async function findPreview(link: Pending): Promise<boolean> {
  const { account, url, attempts } = link;
  try {
    // Without room it isn't even visited. Space may be freed by tomorrow.
    const picture = hasRoom(account, 1) ? await findPicture(url) : undefined;
    if (picture === null) saveWithout(link, attempts, null);
    else if (picture === undefined || !hasRoom(account, picture.bytes.length)) saveWithout(link, attempts, Date.now() + DAY_MS);
    else {
      await store(link, picture);
      return true;
    }
  } catch (err) {
    const wait = err instanceof RefusedError ? undefined : RETRY_AFTER_MS[attempts];
    saveWithout(link, attempts + 1, wait === undefined ? null : Date.now() + wait);
  }
  return false;
}

export class LinkPreviews {
  private readonly onReady: (url: string, account: number) => void;
  private readonly onError: (err: unknown) => void;
  /** The accounts being served. */
  private readonly busy = new Set<number>();
  private waking = false;

  constructor(onReady: (url: string, account: number) => void, onError: (err: unknown) => void) {
    this.onReady = onReady;
    this.onError = onError;
  }

  /** Looks for links without a picture, once the current request is done. Call it whenever one is saved. */
  wake(): void {
    if (this.waking || !ENABLED || !storageConfigured()) return;
    this.waking = true;
    setImmediate(() => {
      this.waking = false;
      try {
        this.start();
      } catch (err) {
        this.onError(err);
      }
    });
  }

  private start(): void {
    const free = AT_ONCE - this.busy.size;
    if (free <= 0) return;
    const pending = all<Pending>(q.pending, Date.now()).filter(({ account }) => !this.busy.has(account));
    for (const link of pending.slice(0, free)) void this.serve(link);
  }

  private async serve(link: Pending): Promise<void> {
    this.busy.add(link.account);
    try {
      if (await findPreview(link)) this.onReady(link.url, link.account);
      this.wake();
    } catch (err) {
      // The database didn't take the answer. Not woken here, or it could be asked for in a loop.
      this.onError(err);
    } finally {
      this.busy.delete(link.account);
    }
  }
}
