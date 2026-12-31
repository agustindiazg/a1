// The picture a web page offers for its previews (og:image and the like), and the size of a picture from its bytes.
import type { ImageType } from "../shared/images.ts";
import { matchesMagic } from "./validation.ts";

/** Enough for any real page. What's beyond is ignored, so a hostile one can't keep us busy. */
const MAX_META_TAGS = 300;
const MAX_TAG_CHARS = 8192;
const NAMES = ["og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src"];

const ENTITIES: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" };

function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|quot|apos|lt|gt));/gi, (whole, dec: string, hex: string, name: string) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? whole;
    const code = dec ? Number(dec) : Number.parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function attributes(tag: string): Map<string, string> {
  const found = new Map<string, string>();
  const part = /\s*(?:(>)|([^\s=>"'/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?|[\s\S])/y;
  for (let m = part.exec(tag); m && !m[1]; m = part.exec(tag)) {
    if (m[2]) found.set(m[2].toLowerCase(), decodeEntities(m[3] ?? m[4] ?? m[5] ?? "").trim());
  }
  return found;
}

/** The pictures a page offers, best first, as full addresses. */
export function pageImages(html: string, pageUrl: string): string[] {
  const byName = new Map<string, string>();
  const starts = /<meta(?=[\s/])/gi;
  for (let i = 0, m = starts.exec(html); m && i < MAX_META_TAGS; i++, m = starts.exec(html)) {
    const tag = attributes(html.slice(starts.lastIndex, starts.lastIndex + MAX_TAG_CHARS));
    const name = (tag.get("property") ?? tag.get("name") ?? "").toLowerCase();
    const content = tag.get("content");
    if (content && NAMES.includes(name) && !byName.has(name) && URL.canParse(content, pageUrl)) {
      byName.set(name, new URL(content, pageUrl).href);
    }
  }
  return [...new Set(NAMES.flatMap((name) => byName.get(name) ?? []))];
}

export type PictureInfo = { type: ImageType; width: number; height: number };

/** What kind of picture these bytes are and its size as shown, or null if it isn't one we keep. */
export function pictureInfo(b: Buffer): PictureInfo | null {
  try {
    const type = (["image/jpeg", "image/png", "image/webp"] as const).find((t) => matchesMagic(t, b));
    if (!type) return null;
    const size = type === "image/png" ? pngSize(b) : type === "image/webp" ? webpSize(b) : jpegSize(b);
    return size && size.width > 0 && size.height > 0 ? { type, ...size } : null;
  } catch {
    return null; // cut short
  }
}

type Size = { width: number; height: number };

function pngSize(b: Buffer): Size | null {
  return b.toString("latin1", 12, 16) === "IHDR" ? { width: b.readUInt32BE(16), height: b.readUInt32BE(20) } : null;
}

function webpSize(b: Buffer): Size | null {
  switch (b.toString("latin1", 12, 16)) {
    case "VP8X":
      return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
    case "VP8L": {
      const bits = b.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    case "VP8 ":
      return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    default:
      return null;
  }
}

function jpegSize(b: Buffer): Size | null {
  let sideways = false;
  for (let at = 2; b[at] === 0xff; ) {
    const marker = b.readUInt8(at + 1);
    if (marker === 0xff) {
      at++; // padding
      continue;
    }
    const length = b.readUInt16BE(at + 2);
    if (length < 2) return null;
    // Start of frame, except the four codes in its range that mean something else.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const [height, width] = [b.readUInt16BE(at + 5), b.readUInt16BE(at + 7)];
      return sideways ? { width: height, height: width } : { width, height };
    }
    if (marker === 0xe1) sideways ||= isSideways(b.subarray(at + 4, at + 2 + length));
    at += 2 + length;
  }
  return null;
}

/** Whether a photo's Exif block says it's shown turned a quarter. */
function isSideways(exif: Buffer): boolean {
  if (exif.toString("latin1", 0, 6) !== "Exif\0\0" || exif.length < 14) return false;
  const tiff = exif.subarray(6);
  const little = tiff.toString("latin1", 0, 2) === "II";
  const u16 = (at: number) => (at + 2 > tiff.length ? 0 : little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const ifd = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  const count = u16(ifd);
  for (let i = 0; i < count && ifd + 14 + i * 12 <= tiff.length; i++) {
    if (u16(ifd + 2 + i * 12) === 0x0112) return u16(ifd + 10 + i * 12) >= 5;
  }
  return false;
}
