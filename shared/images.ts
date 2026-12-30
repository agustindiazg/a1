// Saved images: the wire types, limits and REST routes.

/** Apps scale pictures down (about 2000 px on the long side) before uploading them. */
export const IMAGE_MAX_BYTES = 4 * 1024 * 1024;
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];
export const IMAGE_CAPTION_MAX = 500;

/**
 * A saved picture. Exactly one container is set: a project, or a private owner. The bytes live in object
 * storage, never in the database. Deleted images stay in the trash for 24 hours.
 *
 * REST (writes need the `notes:write` scope on API tokens; agents use the MCP tools *_image(s)):
 *   GET    /api/images               → SavedImage[], newest first
 *   POST   /api/images               { contentType, bytes, width, height, caption?, sourceUrl?, projectId? } → ImageUpload
 *          415 type; 413 over IMAGE_MAX_BYTES or your allowance; 503 storage not set up; 507 storage full.
 *   POST   /api/images/:id/complete  after the upload → SavedImage; only now does anyone see it. Safe to repeat.
 *          409 not uploaded yet; 415 other bytes than announced (start again); 502 storage unreachable (retry).
 *   GET    /api/images/:id/file      → 302 to a signed URL that works for up to an hour. Follow it without
 *          an Authorization header: storage refuses a request that has both.
 *   PATCH  /api/images/:id           { projectId?, caption?, sourceUrl? } → SavedImage
 *   DELETE /api/images/:id           soft delete, restorable for 24 hours
 *   POST   /api/images/:id/restore   → SavedImage
 */
export type SavedImage = {
  id: number;
  projectId: number | null;
  ownerId: number | null;
  /** Who saved it, or null if their account is gone. */
  uploadedBy: number | null;
  caption: string | null;
  /** The page it came from, when known. */
  sourceUrl: string | null;
  contentType: ImageType;
  bytes: number;
  width: number;
  height: number;
  createdAt: number;
};

/**
 * Send the bytes to `upload.url` with exactly these headers before `expiresAt`, then call /complete.
 * A 412 from storage means they already arrived (a repeated request): go on to /complete.
 */
export type ImageUpload = {
  image: SavedImage;
  upload: { method: "PUT"; url: string; headers: Record<string, string>; expiresAt: number };
};
