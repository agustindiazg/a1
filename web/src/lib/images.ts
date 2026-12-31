// Preparing a picture in the browser and uploading it straight to storage (see shared/images.ts).
import { api, ApiRequestError } from "./api.ts";
import { IMAGE_MAX_BYTES, type ImageUpload, type SavedImage } from "../../../shared/images.ts";
import type { LinkPreview } from "../../../shared/types.ts";

const LONG_SIDE = 2000;
/** Long enough for 4 MB on a slow phone; a dead connection gives the form back. */
const UPLOAD_TIMEOUT_MS = 120_000;
const ANSWER_TIMEOUT_MS = 30_000;
const JPEG_QUALITIES = [0.85, 0.7, 0.5];

/** The picture can't be read as an image here (another kind of file, or a format the browser lacks). */
export class UnreadableImageError extends Error {}

export type PreparedImage = { blob: Blob; width: number; height: number };

/**
 * The size to save at: LONG_SIDE, or more for a very long picture (a full-page screenshot), whose text would be
 * unreadable at that size. The Apple apps use the same rule. Never enlarges, and never returns 0 for a thin picture.
 */
export function savedSize(width: number, height: number): { width: number; height: number } {
  const ratio = Math.max(width, height) / Math.min(width, height);
  const max = ratio <= 2.5 ? LONG_SIDE : Math.min((LONG_SIDE * ratio) / 2.5, 8000);
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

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

/** Scales a picture down and redraws it as JPEG, which also leaves out its metadata (location included). */
export async function prepareImage(file: Blob): Promise<PreparedImage> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new UnreadableImageError("Not a readable image");
  });
  try {
    const size = savedSize(bitmap.width, bitmap.height);
    const canvas = Object.assign(document.createElement("canvas"), size);
    const context = canvas.getContext("2d");
    if (!context) throw new UnreadableImageError("No canvas");
    context.fillStyle = "#ffffff"; // JPEG has no transparency
    context.fillRect(0, 0, size.width, size.height);
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    for (const quality of JPEG_QUALITIES) {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob?.type === "image/jpeg" && blob.size <= IMAGE_MAX_BYTES) return { blob, ...size };
    }
    throw new UnreadableImageError("Too large");
  } finally {
    bitmap.close();
  }
}

/** Reserves the image, sends the bytes to storage and publishes it. */
export async function uploadImage(
  picture: PreparedImage,
  details: { caption: string | null; sourceUrl: string | null; projectId: number | null },
): Promise<SavedImage> {
  const { type: contentType, size: bytes } = picture.blob;
  const reservation = { contentType, bytes, width: picture.width, height: picture.height, ...details };
  const soon = () => ({ signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS) });
  const { image, upload } = await api<ImageUpload>("POST", "/api/images", reservation, soon());
  // Another origin, and the URL is already signed: no cookies and only the signed headers.
  const sent = await fetch(upload.url, {
    method: upload.method,
    headers: upload.headers,
    body: picture.blob,
    credentials: "omit",
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  });
  // 412: the bytes are already there, from a request the browser repeated by itself.
  if (!sent.ok && sent.status !== 412) throw new Error(`Storage refused the image (${sent.status})`);
  const complete = () => api<SavedImage>("POST", `/api/images/${image.id}/complete`, undefined, soon());
  // Safe to repeat: a lost answer or a storage hiccup shouldn't send the bytes again.
  return complete().catch((error: unknown) => {
    if (error instanceof ApiRequestError && error.status !== 502) throw error;
    return complete();
  });
}
