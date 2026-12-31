// The picture on a saved link's card. In the background, the server opens each saved address, takes the picture the
// page offers and keeps a copy in object storage, so opening A1 never tells those sites who is looking.
// Each project has its own, and so do each person's private links: one appearing at once would tell that the address was
// saved somewhere else. They count for an account: the project's owner, or whose link it is. Links saved before this existed get theirs the same way.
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
type Pending = LinkPlace & { account: number; attempts: number };
type Picture = PictureInfo & { bytes: Buffer };

const q = {
  ofLink: db.prepare(`
    SELECT id, storage_key, width, height FROM link_previews
    WHERE url = ? AND IFNULL(project_id, 0) = IFNULL(?, 0) AND IFNULL(owner_id, 0) = IFNULL(?, 0)`),
  /** Each account's latest link without an answer yet, or due for another try. In any order: nobody goes first. */
  pending: db.prepare(`
    SELECT account, url, project_id, owner_id, attempts FROM (
      SELECT COALESCE(l.owner_id, pr.owner_id) AS account, l.url, l.project_id, l.owner_id, COALESCE(p.attempts, 0) AS attempts, MAX(l.id)
      FROM links l LEFT JOIN projects pr ON pr.id = l.project_id
        LEFT JOIN link_previews p ON p.url = l.url
          AND IFNULL(p.project_id, 0) = IFNULL(l.project_id, 0) AND IFNULL(p.owner_id, 0) = IFNULL(l.owner_id, 0)
      WHERE l.deleted_at IS NULL AND (p.id IS NULL OR p.next_try_at <= ?)
      GROUP BY account
    ) ORDER BY random()`),
  /** Writes nothing if the place is gone, or already has the picture: a project that changed hands may be visited twice. */
  save: db.prepare(`
    INSERT INTO link_previews (project_id, owner_id, url, storage_key, bytes, width, height, attempts, next_try_at, updated_at)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
    WHERE EXISTS (SELECT 1 FROM projects WHERE id = ?1) OR EXISTS (SELECT 1 FROM users WHERE id = ?2)
    ON CONFLICT (url, IFNULL(project_id, 0), IFNULL(owner_id, 0)) DO UPDATE SET storage_key = excluded.storage_key,
      bytes = excluded.bytes, width = excluded.width, height = excluded.height, attempts = excluded.attempts,
      next_try_at = excluded.next_try_at, updated_at = excluded.updated_at
    WHERE link_previews.storage_key IS NULL`),
  used: db.prepare(`
    SELECT COALESCE(SUM(p.bytes), 0) + (SELECT COALESCE(SUM(bytes), 0) FROM image_deletions WHERE storage_key LIKE '%previews/%') AS total, COALESCE(SUM(p.bytes) FILTER (WHERE COALESCE(p.owner_id, pr.owner_id) = ?1), 0) AS mine,
      (SELECT is_guest FROM users WHERE id = ?1) AS guest
    FROM link_previews p LEFT JOIN projects pr ON pr.id = p.project_id`),
  queueDeletion: db.prepare("INSERT INTO image_deletions (storage_key, bytes, queued_at) VALUES (?, ?, ?)"),
  keep: db.prepare("DELETE FROM image_deletions WHERE storage_key = ?"),
  purge: db.prepare(`
    DELETE FROM link_previews AS p WHERE NOT EXISTS (
      SELECT 1 FROM links l WHERE l.url = p.url AND l.project_id IS p.project_id AND l.owner_id IS p.owner_id)`),
};

const rowOf = (link: LinkPlace) => one<PreviewRow>(q.ofLink, link.url, link.project_id, link.owner_id);

export function previewOf(link: LinkPlace): LinkPreview | null {
  if (!storageConfigured()) return null;
  const row = rowOf(link);
  return row?.storage_key && row.width && row.height ? { id: row.id, width: row.width, height: row.height } : null;
}

/** `id`: only that picture. Whoever asks for one that has changed since would keep the new one as if it were the old. */
export function previewKey(link: LinkPlace, id: number | null): string | null {
  const row = rowOf(link);
  return row && (id === null || row.id === id) ? row.storage_key : null;
}

/** Drops the previews of addresses their place has no links to anymore. A trigger queues their bytes for deletion. */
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
  if (page.contentType.startsWith("image/")) return page.cut ? download(page.url, signal) : asPicture(page.body);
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

function save(link: Pending, picture: { key: string; bytes: number; width: number; height: number } | null, attempts: number, nextTryAt: number | null): boolean {
  const { key = null, bytes = 0, width = null, height = null } = picture ?? {};
  return q.save.run(link.project_id, link.owner_id, link.url, key, bytes, width, height, attempts, nextTryAt, Date.now()).changes === 1;
}

function hasRoom(account: number, bytes: number): boolean {
  const used = one<{ total: number; mine: number; guest: 0 | 1 | null }>(q.used, account);
  if (!used) return false;
  const limit = used.guest ? GUEST_MAX_BYTES : ACCOUNT_MAX_BYTES;
  return used.total + bytes <= TOTAL_MAX_BYTES && used.mine + bytes <= limit && hasRoomFor(bytes);
}

async function store(link: Pending, { bytes, type, width, height }: Picture): Promise<boolean> {
  const key = `${STORAGE_PREFIX}previews/${randomBytes(24).toString("hex")}`;
  // Queued for deletion until its row exists: if the server stops halfway, the sweep takes the bytes away. They count
  // as used from here on.
  q.queueDeletion.run(key, bytes.length, Date.now());
  await putObject(key, { contentType: type, body: bytes });
  return tx(() => {
    const saved = save(link, { key, bytes: bytes.length, width, height }, 0, null);
    if (saved) q.keep.run(key);
    return saved;
  });
}

/** Whether the link got its picture. Without one it still leaves a row, so an address is never asked for in a loop. */
async function findPreview(link: Pending): Promise<boolean> {
  const { account, url, attempts } = link;
  const waitForRoom = () => save(link, null, attempts, Date.now() + DAY_MS); // space may be freed by tomorrow
  // Sites aren't visited for a picture that may not fit.
  if (!hasRoom(account, PICTURE_MAX_BYTES)) {
    waitForRoom();
    return false;
  }
  try {
    const picture = await findPicture(url);
    if (!picture) save(link, null, attempts, null);
    else if (hasRoom(account, picture.bytes.length)) return await store(link, picture);
    else waitForRoom(); // something else took it during the visit
  } catch (err) {
    const wait = err instanceof RefusedError ? undefined : RETRY_AFTER_MS[attempts];
    save(link, null, attempts + 1, wait === undefined ? null : Date.now() + wait);
  }
  return false;
}

export class LinkPreviews {
  private readonly onReady: (link: LinkPlace) => void;
  private readonly onError: (err: unknown) => void;
  /** The accounts being served. */
  private readonly busy = new Set<number>();
  private waking = false;

  constructor(onReady: (link: LinkPlace) => void, onError: (err: unknown) => void) {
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
      if (await findPreview(link)) this.onReady(link);
      this.wake();
    } catch (err) {
      // The database didn't take the answer. Not woken here, or it could be asked for in a loop.
      this.onError(err);
    } finally {
      this.busy.delete(link.account);
    }
  }
}
