// Saved images: pictures people keep in a project, or privately. The database holds who, where and what;
// the bytes live in object storage (storage.ts). Saving takes three steps: POST /api/images reserves the
// image and answers with a signed URL, the app PUTs the bytes there, and POST /api/images/:id/complete
// checks them and shows the image to everyone who can see it.
import { randomBytes } from "node:crypto";
import { canonicalUrl } from "../shared/note-lines.ts";
import { isOneOf, isRecord } from "../shared/decode.ts";
import {
  IMAGE_CAPTION_MAX,
  IMAGE_MAX_BYTES,
  IMAGE_TYPES,
  THUMBNAIL_MAX_BYTES,
  type ImageType,
  type ImageUpload,
  type SavedImage,
} from "../shared/images.ts";
import { IS_PROD_DEPLOY } from "./app-env.ts";
import { all, db, one, tx } from "./db.ts";
import { HttpError } from "./http.ts";
import { placeOnBoard, placeWaitingImages, type BoardRow } from "./image-board.ts";
import { DENIED, can, requireCan } from "./permissions.ts";
import { memberIds } from "./projects.ts";
import { deleteObject, peekObject, readObject, readUrl, storageConfigured, uploadUrl } from "./storage.ts";
import { matchesMagic, parseOptionalId } from "./validation.ts";

const MB = 1024 * 1024;
const USER_LIMIT_BYTES = 500 * MB;
const GUEST_LIMIT_BYTES = 50 * MB;
/** Everyone's images together: keeps the bucket inside R2's free 10 GB unless raised on purpose. */
const TOTAL_LIMIT_BYTES = (Number(process.env["IMAGE_STORAGE_LIMIT_GB"]) || 9) * 1024 * MB;
const UPLOAD_TTL_MS = 10 * 60_000;
/** A reserved image whose bytes never arrived is dropped after this. */
const UNFINISHED_TTL_MS = 60 * 60_000;
const MAX_SIDE = 20_000;
/**
 * Dev runs on a copy of prod's database, so its rows name prod's objects. Each deployment writes and
 * deletes only under its own prefix, even if both were given the same bucket. Anything but prod is dev.
 */
export const STORAGE_PREFIX = IS_PROD_DEPLOY ? "images/" : "dev/";
/** Storage is down rather than failing on one object: leave the rest for the next sweep. */
const MAX_SWEEP_FAILURES = 3;
export const THUMBNAIL_TYPE = "image/jpeg";
export const newThumbnailKey = () => `${STORAGE_PREFIX}thumbs/${randomBytes(24).toString("hex")}`;

export type ImageActor = { id: number; guest: boolean; allowedProjectIds: ReadonlySet<number> | null };
export type ImageChange = { projectId?: number | null; caption?: unknown; sourceUrl?: unknown };

export type ImageRow = BoardRow & {
  uploaded_by: number | null;
  storage_key: string;
  mime: ImageType;
  bytes: number;
  thumb_key: string | null;
  thumb_bytes: number;
  caption: string | null;
  source_url: string | null;
  ready: 0 | 1;
  created_at: number;
  deleted_at: number | null;
};

const q = {
  visibleTo: db.prepare(`
    SELECT i.* FROM images i
    WHERE i.ready = 1 AND i.deleted_at IS NULL
      AND (i.owner_id = ?1 OR i.project_id IN (SELECT project_id FROM project_members WHERE user_id = ?1))
    ORDER BY i.created_at DESC, i.id DESC`),
  byId: db.prepare("SELECT * FROM images WHERE id = ?"),
  insert: db.prepare(`
    INSERT INTO images (project_id, owner_id, uploaded_by, storage_key, mime, bytes, width, height, thumb_key, thumb_bytes, caption, source_url, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`),
  finish: db.prepare("UPDATE images SET ready = 1 WHERE id = ? RETURNING *"),
  dropThumbnail: db.prepare("UPDATE images SET thumb_key = NULL, thumb_bytes = 0 WHERE id = ?"),
  queueDeletion: db.prepare("INSERT OR IGNORE INTO image_deletions (storage_key, bytes, queued_at) VALUES (?, ?, ?)"),
  update: db.prepare(
    "UPDATE images SET project_id = ?, owner_id = ?, caption = ?, source_url = ? WHERE id = ? RETURNING *",
  ),
  setDeleted: db.prepare("UPDATE images SET deleted_at = ? WHERE id = ? RETURNING *"),
  remove: db.prepare("DELETE FROM images WHERE id = ?"),
  usedBy: db.prepare("SELECT COALESCE(SUM(bytes + thumb_bytes), 0) AS n FROM images WHERE uploaded_by = ?"),
  /** Counts bytes still waiting to be deleted from storage too. */
  usedByAll: db.prepare(`
    SELECT (SELECT COALESCE(SUM(bytes + thumb_bytes), 0) FROM images) + (SELECT COALESCE(SUM(bytes), 0) FROM link_previews)
      + (SELECT COALESCE(SUM(bytes), 0) FROM image_deletions) AS n`),
  purgeTrash: db.prepare("DELETE FROM images WHERE deleted_at < ?"),
  purgeUnfinished: db.prepare("DELETE FROM images WHERE ready = 0 AND created_at < ?"),
  doomed: db.prepare("SELECT storage_key FROM image_deletions WHERE queued_at < ? ORDER BY queued_at LIMIT 200"),
  forgetDoomed: db.prepare("DELETE FROM image_deletions WHERE storage_key = ?"),
  postponeDoomed: db.prepare("UPDATE image_deletions SET queued_at = ? WHERE storage_key = ?"),
};

export function toSavedImage(row: ImageRow): SavedImage {
  return {
    id: row.id,
    projectId: row.project_id,
    ownerId: row.owner_id,
    uploadedBy: row.uploaded_by,
    caption: row.caption,
    sourceUrl: row.source_url,
    contentType: row.mime,
    bytes: row.bytes,
    width: row.width,
    height: row.height,
    hasThumbnail: row.thumb_key !== null,
    board: { x: row.board_x, y: row.board_y, z: row.board_z },
    createdAt: row.created_at,
  };
}

function returned(row: ImageRow | undefined): ImageRow {
  if (!row) throw new Error("images write returned no row");
  return row;
}

// ---------- access: like links, project images follow the project and private ones are their owner's ----------

function access(actor: ImageActor, row: ImageRow): "edit" | "view" | null {
  if (row.project_id === null) return row.owner_id === actor.id && !actor.allowedProjectIds ? "edit" : null;
  if (can(actor, row.project_id, "edit-images")) return "edit";
  return can(actor, row.project_id, "view") ? "view" : null;
}

/** An image this person can see, in the trash or not (404 otherwise), and may edit when `need` is "edit" (403). */
function requireAny(actor: ImageActor, id: number, need: "view" | "edit"): ImageRow {
  const row = one<ImageRow>(q.byId, id);
  const allowed = row?.ready ? access(actor, row) : null;
  if (!row || !allowed) throw new HttpError(404, "Image not found");
  if (need === "edit" && allowed !== "edit") throw new HttpError(403, DENIED["edit-images"]);
  return row;
}

export function requireImage(actor: ImageActor, id: number, need: "view" | "edit"): ImageRow {
  const row = requireAny(actor, id, need);
  if (row.deleted_at !== null) throw new HttpError(404, "Image not found");
  return row;
}

/** Where an image may be saved: a project the actor can edit images in, or (null) their private images. */
export function requireContainer(actor: ImageActor, projectId: number | null): void {
  if (projectId !== null) requireCan(actor, projectId, "edit-images");
  else if (actor.allowedProjectIds) {
    throw new HttpError(403, "This token is limited to specific projects, so it can't use private images");
  }
}

export function imagesVisibleTo(actor: Pick<ImageActor, "id" | "allowedProjectIds">): ImageRow[] {
  const allowed = actor.allowedProjectIds;
  return all<ImageRow>(q.visibleTo, actor.id).filter(
    (row) => !allowed || (row.project_id !== null && allowed.has(row.project_id)),
  );
}

// ---------- input ----------

function parseCaption(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new HttpError(400, "caption must be a string or null");
  const caption = value.trim();
  if (caption.length > IMAGE_CAPTION_MAX) {
    throw new HttpError(400, `Caption must be at most ${IMAGE_CAPTION_MAX} characters`);
  }
  return caption || null;
}

function parseSourceUrl(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  const url = typeof value === "string" ? canonicalUrl(value) : null;
  if (!url) throw new HttpError(400, "sourceUrl must be an HTTP or HTTPS URL without embedded credentials");
  return url;
}

function parseSide(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_SIDE) {
    throw new HttpError(400, `${field} must be a whole number of pixels from 1 to ${MAX_SIDE}`);
  }
  return value;
}

function parseSize(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new HttpError(400, "bytes must be the file's size");
  }
  if (value > IMAGE_MAX_BYTES) throw new HttpError(413, `Images can be at most ${IMAGE_MAX_BYTES / MB} MB`);
  return value;
}

/** The announced thumbnail's size, or 0 without one. */
function parseThumbnail(value: unknown): number {
  if (value === undefined || value === null) return 0;
  const bytes = isRecord(value) ? value["bytes"] : undefined;
  if (typeof bytes !== "number" || !Number.isInteger(bytes) || bytes < 1 || bytes > THUMBNAIL_MAX_BYTES) {
    throw new HttpError(400, `thumbnail must be { bytes }, up to ${THUMBNAIL_MAX_BYTES / 1024} KB`);
  }
  return bytes;
}

function parseType(value: unknown): ImageType {
  if (!isOneOf(IMAGE_TYPES, value)) throw new HttpError(415, `Image must be one of: ${IMAGE_TYPES.join(", ")}`);
  return value;
}

/** Whether the bucket has room for this much more, counting link previews and everyone's images. */
export function hasRoomFor(bytes: number): boolean {
  return (one<{ n: number }>(q.usedByAll)?.n ?? 0) + bytes <= TOTAL_LIMIT_BYTES;
}

/** Images in the trash still count: their bytes are stored until they're purged. */
function requireSpace(actor: ImageActor, bytes: number): void {
  const mine = one<{ n: number }>(q.usedBy, actor.id)?.n ?? 0;
  const limit = actor.guest ? GUEST_LIMIT_BYTES : USER_LIMIT_BYTES;
  if (mine + bytes > limit) {
    throw new HttpError(413, `Your images are using all of your ${limit / MB} MB. Delete some to save more`);
  }
  if (!hasRoomFor(bytes)) throw new HttpError(507, "Image storage is full");
}

/** Runs a storage request, turning its failures into an answer the person can act on. */
async function fromStorage<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    const failure = new HttpError(502, "Image storage isn't responding. Try again in a moment");
    failure.cause = err;
    throw failure;
  }
}

function requireStorage(): void {
  if (!storageConfigured()) throw new HttpError(503, "Image storage isn't set up on this server");
}

// ---------- the service behind HTTP and MCP ----------

type Deps = {
  sendTo: (userIds: number[], event: "images-changed", data: Record<string, never>) => void;
  checkRateLimit: (key: string, max: number, windowMs: number) => void;
};

export class ImageService {
  private readonly deps: Deps;
  constructor(deps: Deps) {
    this.deps = deps;
  }

  /** Tells everyone who could see the image before, or can now. */
  private announce(...rows: ImageRow[]): void {
    const audience = rows.flatMap((r) => (r.project_id === null ? [r.owner_id ?? 0] : memberIds(r.project_id)));
    this.deps.sendTo([...new Set(audience)], "images-changed", {});
  }

  /** Reserves an image and says where to upload it. Nobody sees it until complete(). */
  create(actor: ImageActor, body: Record<string, unknown>): ImageUpload {
    const projectId = parseOptionalId(body["projectId"], "projectId");
    requireContainer(actor, projectId);
    const file = { contentType: parseType(body["contentType"]), bytes: parseSize(body["bytes"]) };
    const width = parseSide(body["width"], "width");
    const height = parseSide(body["height"], "height");
    const thumbBytes = parseThumbnail(body["thumbnail"]);
    const caption = parseCaption(body["caption"]);
    const sourceUrl = parseSourceUrl(body["sourceUrl"]);
    requireStorage();
    this.deps.checkRateLimit(`image-upload:${actor.id}`, 60, 10 * 60_000);
    requireSpace(actor, file.bytes + thumbBytes);
    const key = STORAGE_PREFIX + randomBytes(24).toString("hex");
    const thumbKey = thumbBytes > 0 ? newThumbnailKey() : null;
    const ownerId = projectId === null ? actor.id : null;
    const row = returned(
      one<ImageRow>(
        q.insert,
        projectId,
        ownerId,
        actor.id,
        key,
        file.contentType,
        file.bytes,
        width,
        height,
        thumbKey,
        thumbBytes,
        caption,
        sourceUrl,
        Date.now(),
      ),
    );
    const target = (to: string, what: { contentType: string; bytes: number }) =>
      ({ method: "PUT", ...uploadUrl(to, what, UPLOAD_TTL_MS) }) as const;
    return {
      image: toSavedImage(row),
      upload: target(key, file),
      thumbnailUpload: thumbKey === null ? null : target(thumbKey, { contentType: THUMBNAIL_TYPE, bytes: thumbBytes }),
    };
  }

  /** Checks that the bytes arrived and are what was announced, then shows the image. Safe to repeat. */
  async complete(actor: ImageActor, id: number): Promise<SavedImage> {
    const mine = () => {
      const row = one<ImageRow>(q.byId, id);
      if (!row || row.uploaded_by !== actor.id || row.deleted_at !== null) throw new HttpError(404, "Image not found");
      // Someone else in the project may have moved it to their private images since.
      if (row.project_id === null && row.owner_id !== actor.id) throw new HttpError(404, "Image not found");
      // It's in a project they left (or their token can't reach): no different from a missing one.
      if (row.project_id !== null && !can(actor, row.project_id, "view")) throw new HttpError(404, "Image not found");
      requireContainer(actor, row.project_id);
      return row;
    };
    const reserved = mine();
    if (reserved.ready) return toSavedImage(reserved);
    requireStorage();
    const [stored, thumbnail] = await fromStorage(
      Promise.all([peekObject(reserved.storage_key), reserved.thumb_key ? peekObject(reserved.thumb_key) : null]),
    );
    // The upload took a moment: the project, or this person's place in it, may be gone.
    const row = mine();
    if (row.ready) return toSavedImage(row);
    if (!stored) throw new HttpError(409, "The image hasn't been uploaded yet");
    if (stored.bytes !== row.bytes || !matchesMagic(row.mime, stored.head)) {
      q.remove.run(row.id);
      throw new HttpError(415, `The file isn't the ${row.mime} image that was announced`);
    }
    const ready = tx(() => {
      const usable = thumbnail?.bytes === row.thumb_bytes && matchesMagic(THUMBNAIL_TYPE, thumbnail.head);
      if (row.thumb_key && !usable) {
        q.queueDeletion.run(row.thumb_key, row.thumb_bytes, Date.now());
        q.dropThumbnail.run(row.id);
      }
      placeOnBoard(returned(one<ImageRow>(q.finish, row.id)));
      return returned(one<ImageRow>(q.byId, row.id));
    });
    this.announce(ready);
    return toSavedImage(ready);
  }

  /** A URL that shows the image to whoever holds it, for up to an hour. */
  fileUrl(actor: ImageActor, id: number): string {
    const row = requireImage(actor, id, "view");
    requireStorage();
    return readUrl(row.storage_key);
  }

  /** The same for its thumbnail, or for the picture itself if it has none. */
  thumbnailUrl(actor: ImageActor, id: number): string {
    const row = requireImage(actor, id, "view");
    requireStorage();
    return readUrl(row.thumb_key ?? row.storage_key);
  }

  async read(actor: ImageActor, id: number): Promise<{ data: Buffer; mimeType: string }> {
    const row = requireImage(actor, id, "view");
    requireStorage();
    return { data: await fromStorage(readObject(row.storage_key)), mimeType: row.mime };
  }

  /** Changes the caption or source, or moves the image (projectId null: private to the actor). */
  change(actor: ImageActor, id: number, change: ImageChange): ImageRow {
    const before = requireImage(actor, id, "edit");
    let place: Pick<ImageRow, "project_id" | "owner_id"> = before;
    if (change.projectId !== undefined && change.projectId !== before.project_id) {
      requireContainer(actor, change.projectId);
      place = { project_id: change.projectId, owner_id: change.projectId === null ? actor.id : null };
    }
    const caption = change.caption === undefined ? before.caption : parseCaption(change.caption);
    const sourceUrl = change.sourceUrl === undefined ? before.source_url : parseSourceUrl(change.sourceUrl);
    if (place === before && caption === before.caption && sourceUrl === before.source_url) return before;
    const after = tx(() => {
      const row = returned(one<ImageRow>(q.update, place.project_id, place.owner_id, caption, sourceUrl, id));
      if (place === before) return row;
      placeOnBoard(row);
      return returned(one<ImageRow>(q.byId, id));
    });
    this.announce(before, after);
    return after;
  }

  /** Moves an image to the trash for 24 hours; restore() brings it back. */
  trash(actor: ImageActor, id: number): ImageRow {
    requireImage(actor, id, "edit");
    const row = returned(one<ImageRow>(q.setDeleted, Date.now(), id));
    this.announce(row);
    return row;
  }

  restore(actor: ImageActor, id: number): ImageRow {
    if (requireAny(actor, id, "edit").deleted_at === null) throw new HttpError(409, "Image is not deleted");
    const row = tx(() => {
      const back = returned(one<ImageRow>(q.setDeleted, null, id));
      if (back.board_z > 0) return back;
      placeOnBoard(back); // it was in the trash when the Canvas arrived
      return returned(one<ImageRow>(q.byId, id));
    });
    this.announce(row);
    return row;
  }
}

placeWaitingImages();

// ---------- cleanup ----------

/** Drops images that have been in the trash since `cutoff`, and reserved ones whose bytes never arrived. */
export function purgeImages(cutoff: number): void {
  tx(() => {
    q.purgeTrash.run(cutoff);
    q.purgeUnfinished.run(Date.now() - UNFINISHED_TTL_MS);
  });
}

async function deleteStored(key: string): Promise<void> {
  if (key.startsWith(STORAGE_PREFIX)) await deleteObject(key);
  q.forgetDoomed.run(key);
}

let sweeping = false;

/**
 * Deletes the stored bytes of images and link previews that are gone. A database trigger queues them however the row went
 * (trash, a deleted project or account). They wait until no upload URL for them can still be valid, so a
 * late upload can't leave bytes behind. What storage fails to delete stays queued for the next sweep, and this throws.
 */
export async function sweepStoredImages(): Promise<void> {
  if (sweeping || !storageConfigured()) return;
  sweeping = true;
  try {
    const due = all<{ storage_key: string }>(q.doomed, Date.now() - UPLOAD_TTL_MS - 60_000);
    const failures: unknown[] = [];
    for (const { storage_key: key } of due) {
      if (failures.length === MAX_SWEEP_FAILURES) break;
      await deleteStored(key).catch((err: unknown) => {
        failures.push(err);
        q.postponeDoomed.run(Date.now(), key); // to the back of the queue, so it can't hold up the others
      });
    }
    if (failures.length > 0) throw new AggregateError(failures, "Some images are still in storage");
  } finally {
    sweeping = false;
  }
}
