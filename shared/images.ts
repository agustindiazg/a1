// Saved images: the wire types, limits and REST routes.

/** Apps scale pictures down (about 2000 px on the long side) before uploading them. */
export const IMAGE_MAX_BYTES = 4 * 1024 * 1024;
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];
export const IMAGE_CAPTION_MAX = 500;
/** A smaller JPEG for grids, so a page of pictures doesn't download every one whole. Its long side, in pixels. */
export const THUMBNAIL_SIDE = 800;
export const THUMBNAIL_MAX_BYTES = 512 * 1024;

/**
 * The size that fits `longSide`, or more for a very long picture (a full-page screenshot), which would end up too
 * narrow to read. The Apple apps use the same rule. Never enlarges, and never returns 0 for a thin picture.
 */
export function scaledSize(width: number, height: number, longSide: number): { width: number; height: number } {
  const ratio = Math.max(width, height) / Math.min(width, height);
  const max = ratio <= 2.5 ? longSide : Math.min((longSide * ratio) / 2.5, longSide * 4);
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * A saved picture. Exactly one container is set: a project, or a private owner. The bytes live in object
 * storage, never in the database. Deleted images stay in the trash for 24 hours.
 *
 * REST (writes need the `notes:write` scope on API tokens; agents use the MCP tools *_image(s)):
 *   GET    /api/images               → SavedImage[], newest first
 *   POST   /api/images               { contentType, bytes, width, height, caption?, sourceUrl?, projectId?,
 *                                      thumbnail?: { bytes } } → ImageUpload. The thumbnail is a JPEG, scaled with
 *          scaledSize(width, height, THUMBNAIL_SIDE); leave it out for a picture that's already that small.
 *          415 type; 413 over IMAGE_MAX_BYTES or your allowance; 503 storage not set up; 507 storage full.
 *   POST   /api/images/:id/complete  after the upload → SavedImage; only now does anyone see it. Safe to repeat.
 *          409 not uploaded yet; 415 other bytes than announced (start again); 502 storage unreachable (retry).
 *   GET    /api/images/:id/file      → 302 to a signed URL that works for up to an hour. Follow it without
 *          an Authorization header: storage refuses a request that has both.
 *   GET    /api/images/:id/thumbnail → the same for its thumbnail, or for the picture itself if it has none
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
  /** False for a small picture, and for one saved by an app from before thumbnails. */
  hasThumbnail: boolean;
  /** Its place on the Canvas. */
  board: { x: number; y: number; z: number };
  createdAt: number;
};

/**
 * The Canvas: a board per project, the same for everyone in it, and one per person for their private images. Every
 * image is BOARD_WIDTH wide and as tall as boardSize says; x and y are its top left corner, and a higher z is above.
 *
 *   POST   /api/image-board/move     { projectId, images: { id, x, y, z? }[] } → BoardResult. Without z it goes on top.
 *          All of them or none; 404 if one isn't there anymore.
 *   POST   /api/image-board/arrange  { projectId, imageIds? } → BoardResult. Lines up all of them, or only those.
 *
 * Everyone who sees the board gets the change as an `image-board` event. The server places new images.
 */
export type BoardChange = { projectId: number | null; positions: BoardPosition[] };
/** What move and arrange answer: also where those images were as the server changed them, to undo it. */
export type BoardResult = BoardChange & { previous: BoardPosition[] };
export type BoardPosition = { id: number; x: number; y: number; z: number };

export const BOARD_WIDTH = 250;
/** Positions go from -BOARD_LIMIT to BOARD_LIMIT. */
export const BOARD_LIMIT = 1_000_000;
/** The highest `z`: browsers stop telling layers apart soon after twice this, which is what they use while dragging. */
export const BOARD_LAYER_MAX = 1_000_000_000;
/** Images moved by one request: more than a board has, so tidying it can be undone. */
export const BOARD_MOVE_MAX = 10_000;
/** The same for an agent's call, which has to fit in a message. */
export const BOARD_AGENT_MOVE_MAX = 1000;

/** Very long or very wide pictures are cropped on the board. The Apple apps use the same limits. */
export function boardSize(image: { width: number; height: number }): { width: number; height: number } {
  const ratio = Math.min(2.5, Math.max(0.4, image.width / image.height));
  return { width: BOARD_WIDTH, height: BOARD_WIDTH / ratio };
}

type UploadTarget = { method: "PUT"; url: string; headers: Record<string, string>; expiresAt: number };

/**
 * Send the bytes to `upload.url` with exactly these headers before `expiresAt`, then call /complete.
 * A 412 from storage means they already arrived (a repeated request): go on to /complete.
 * The thumbnail goes to `thumbnailUpload` the same way, also before /complete: without it, or with other bytes than
 * announced, the image is saved with no thumbnail.
 */
export type ImageUpload = {
  image: SavedImage;
  upload: UploadTarget;
  /** Null unless a thumbnail was announced. */
  thumbnailUpload: UploadTarget | null;
};
