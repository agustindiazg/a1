// Preparing a picture in the browser and uploading it straight to storage (see shared/images.ts).
import { api, ApiRequestError } from "./api.ts";
import { IMAGE_MAX_BYTES, scaledSize, THUMBNAIL_MAX_BYTES, THUMBNAIL_SIDE, type ImageUpload, type SavedImage } from "../../../shared/images.ts";
import type { LinkPreview } from "../../../shared/types.ts";

const LONG_SIDE = 2000;
/** Long enough for 4 MB on a slow phone; a dead connection gives the form back. */
const UPLOAD_TIMEOUT_MS = 120_000;
const ANSWER_TIMEOUT_MS = 30_000;
const JPEG_QUALITIES = [0.85, 0.7, 0.5];

/** The picture can't be read as an image here (another kind of file, or a format the browser lacks). */
export class UnreadableImageError extends Error {}

export type PreparedImage = {
  blob: Blob;
  width: number;
  height: number;
  /** For grids. Null for a picture that's already small. */
  thumbnail: Blob | null;
};

/** The first picture among pasted or dropped files. */
export function imageFileIn(files: Iterable<File> | null | undefined): File | null {
  return [...(files ?? [])].find((file) => file.type.startsWith("image/")) ?? null;
}

/** Whether a button can read the clipboard (phones have no paste shortcut). Needs HTTPS or localhost. */
export const canPasteImage = () => "clipboard" in navigator && "read" in navigator.clipboard;

/** The copied picture, or null if there isn't one. Call it straight from a tap: iPhone asks to confirm. */
export async function readCopiedImage(): Promise<File | null> {
  for (const item of await navigator.clipboard.read()) {
    const type = item.types.find((name) => name.startsWith("image/"));
    if (type) return new File([await item.getType(type)], "pasted", { type });
  }
  return null;
}

export const imageFileUrl = (image: SavedImage) => `/api/images/${image.id}/file`;
export const imageThumbnailUrl = (image: SavedImage) => `/api/images/${image.id}/thumbnail`;
/** With the preview's id, so another picture is another address. */
export const linkPreviewUrl = (linkId: number, preview: LinkPreview) => `/api/links/${linkId}/preview?v=${preview.id}`;

/**
 * What a viewer opened on `ids` shows now: the pictures still there, in the order they had, so one added
 * meanwhile doesn't move you. If the one you were on is gone, the next takes its place, or else the one before.
 */
export function gallery<T extends { id: number }>(ids: readonly number[], currentId: number, visible: readonly T[]): { images: T[]; current: T | null } {
  const byId = new Map(visible.map((image) => [image.id, image]));
  const present = (some: readonly number[]) => some.flatMap((id) => byId.get(id) ?? []);
  const at = ids.indexOf(currentId);
  const before = present(ids.slice(0, at));
  const after = present(ids.slice(at));
  return { images: [...before, ...after], current: after[0] ?? before.at(-1) ?? null };
}

type Size = { width: number; height: number };

function drawn(picture: CanvasImageSource, size: Size): HTMLCanvasElement {
  const canvas = Object.assign(document.createElement("canvas"), size);
  const context = canvas.getContext("2d");
  if (!context) throw new UnreadableImageError("No canvas");
  context.fillStyle = "#ffffff"; // JPEG has no transparency
  context.fillRect(0, 0, size.width, size.height);
  context.imageSmoothingQuality = "high";
  context.drawImage(picture, 0, 0, size.width, size.height);
  return canvas;
}

/** The best JPEG that fits in `maxBytes`, if any does. */
async function toJpeg(canvas: HTMLCanvasElement, maxBytes: number): Promise<Blob | null> {
  for (const quality of JPEG_QUALITIES) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob?.type === "image/jpeg" && blob.size <= maxBytes) return blob;
  }
  return null;
}

/** Scales a picture down and redraws it as JPEG, which also leaves out its metadata (location included). */
export async function prepareImage(file: Blob): Promise<PreparedImage> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new UnreadableImageError("Not a readable image");
  });
  try {
    const size = scaledSize(bitmap.width, bitmap.height, LONG_SIDE);
    const canvas = drawn(bitmap, size);
    const blob = await toJpeg(canvas, IMAGE_MAX_BYTES);
    if (!blob) throw new UnreadableImageError("Too large");
    const small = scaledSize(size.width, size.height, THUMBNAIL_SIDE);
    const thumbnail = small.width < size.width || small.height < size.height ? await toJpeg(drawn(canvas, small), THUMBNAIL_MAX_BYTES) : null;
    return { blob, ...size, thumbnail };
  } finally {
    bitmap.close();
  }
}

/** Another origin, and the URL is already signed: no cookies and only the signed headers. */
async function send(upload: ImageUpload["upload"], body: Blob): Promise<void> {
  const { method, headers, url } = upload;
  const sent = await fetch(url, { method, headers, body, credentials: "omit", signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
  // 412: the bytes are already there, from a request the browser repeated by itself.
  if (!sent.ok && sent.status !== 412) throw new Error(`Storage refused the image (${sent.status})`);
}

/** Reserves the image, sends the bytes to storage and publishes it. */
export async function uploadImage(
  picture: PreparedImage,
  details: { caption: string | null; sourceUrl: string | null; projectId: number | null },
): Promise<SavedImage> {
  const { type: contentType, size: bytes } = picture.blob;
  const thumbnail = picture.thumbnail && { bytes: picture.thumbnail.size };
  const reservation = { contentType, bytes, width: picture.width, height: picture.height, thumbnail, ...details };
  const soon = () => ({ signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS) });
  const { image, upload, thumbnailUpload } = await api<ImageUpload>("POST", "/api/images", reservation, soon());
  await Promise.all([
    send(upload, picture.blob),
    // Without it the image is saved all the same, and grids show the whole picture.
    picture.thumbnail && thumbnailUpload && send(thumbnailUpload, picture.thumbnail).catch(() => undefined),
  ]);
  const complete = () => api<SavedImage>("POST", `/api/images/${image.id}/complete`, undefined, soon());
  // Safe to repeat: a lost answer or a storage hiccup shouldn't send the bytes again.
  return complete().catch((error: unknown) => {
    if (error instanceof ApiRequestError && error.status !== 502) throw error;
    return complete();
  });
}
