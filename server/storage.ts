// Object storage for saved images: Cloudflare R2, or anything else that speaks the S3 API. The bucket
// is private. Apps upload to it and read from it with short-lived signed URLs, so people's image bytes
// don't pass through this server (link previews do: it's the one that downloads them). Without the R2_* settings, storageConfigured() is false and uploads say so.
import { createHash, createHmac } from "node:crypto";
import { env } from "./app-env.ts";

const REQUEST_TIMEOUT_MS = 15_000;
/** Reads are signed from the start of the current window, so a URL (and its cached image) repeats within it. */
const READ_WINDOW_MS = 30 * 60_000;

type SignInput = {
  method: "GET" | "PUT" | "DELETE";
  url: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  signedAt: Date;
  expiresSeconds: number;
  /** Headers the request must carry, exactly as given. */
  headers?: Record<string, string>;
};

type Config = { base: string; accessKeyId: string; secretAccessKey: string };

function config(): Config | null {
  const endpoint = env("R2_ENDPOINT").replace(/\/+$/, "");
  const bucket = env("R2_BUCKET");
  const accessKeyId = env("R2_ACCESS_KEY_ID");
  const secretAccessKey = env("R2_SECRET_ACCESS_KEY");
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  return { base: `${endpoint}/${bucket}`, accessKeyId, secretAccessKey };
}

export function storageConfigured(): boolean {
  return config() !== null;
}

/** encodeURIComponent, plus the characters AWS's signature also wants escaped. */
function encode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function hmac(key: string | Buffer, value: string): Buffer {
  return createHmac("sha256", key).update(value).digest();
}

/** A URL that allows one kind of request to one object until it expires (AWS Signature Version 4, query form). */
export function signUrl(input: SignInput): string {
  const url = new URL(input.url);
  const timestamp = input.signedAt.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = timestamp.slice(0, 8);
  const scope = `${day}/${input.region}/s3/aws4_request`;
  const headers = Object.entries({ host: url.host, ...input.headers })
    .map(([name, value]): [string, string] => [name.toLowerCase(), value.trim()])
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const signedHeaders = headers.map(([name]) => name).join(";");
  // Already in the alphabetical order the signature needs.
  const query = Object.entries({
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${input.accessKeyId}/${scope}`,
    "X-Amz-Date": timestamp,
    "X-Amz-Expires": String(input.expiresSeconds),
    "X-Amz-SignedHeaders": signedHeaders,
  })
    .map(([name, value]) => `${encode(name)}=${encode(value)}`)
    .join("&");
  const canonicalHeaders = headers.map(([name, value]) => `${name}:${value}\n`).join("");
  const request = [input.method, url.pathname, query, canonicalHeaders, signedHeaders, "UNSIGNED-PAYLOAD"].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", timestamp, scope, createHash("sha256").update(request).digest("hex")].join("\n");
  const signingKey = [input.region, "s3", "aws4_request"].reduce<Buffer>(
    hmac,
    hmac(`AWS4${input.secretAccessKey}`, day),
  );
  const signature = createHmac("sha256", signingKey).update(toSign).digest("hex");
  return `${url.origin}${url.pathname}?${query}&X-Amz-Signature=${signature}`;
}

type ObjectRequest = Pick<SignInput, "method" | "expiresSeconds" | "headers"> & { signedAt: number };

function signedFor(key: string, { signedAt, ...request }: ObjectRequest): string {
  const c = config();
  if (!c) throw new Error("Image storage is not configured");
  return signUrl({
    ...request,
    url: `${c.base}/${key.split("/").map(encode).join("/")}`,
    region: "auto",
    accessKeyId: c.accessKeyId,
    secretAccessKey: c.secretAccessKey,
    signedAt: new Date(signedAt),
  });
}

/**
 * Where to PUT an object's bytes, and the headers to send with them. The size is signed too: HTTP
 * clients send Content-Length by themselves, and browsers don't allow setting it.
 */
export function uploadUrl(
  key: string,
  file: { contentType: string; bytes: number },
  ttlMs: number,
): { url: string; headers: Record<string, string>; expiresAt: number } {
  const now = Date.now();
  const headers = {
    "Content-Type": file.contentType,
    // A key's bytes never change, so whoever may see the image can keep it.
    "Cache-Control": "private, max-age=31536000, immutable",
    // Only the first upload counts (storage answers 412 to another): the URL can't replace a published image.
    "If-None-Match": "*",
  };
  const url = signedFor(key, {
    method: "PUT",
    signedAt: now,
    expiresSeconds: ttlMs / 1000,
    headers: { ...headers, "Content-Length": String(file.bytes) },
  });
  return { url, headers, expiresAt: now + ttlMs };
}

/** Where to GET an object's bytes, for the next 30 to 60 minutes. */
export function readUrl(key: string): string {
  const windowStart = Math.floor(Date.now() / READ_WINDOW_MS) * READ_WINDOW_MS;
  return signedFor(key, { method: "GET", signedAt: windowStart, expiresSeconds: (2 * READ_WINDOW_MS) / 1000 });
}

function request(method: "GET" | "DELETE", key: string, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(signedFor(key, { method, signedAt: Date.now(), expiresSeconds: 60 }), {
    method,
    headers,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

/** An object's size and first 16 bytes, or null if nothing was uploaded there. */
export async function peekObject(key: string): Promise<{ bytes: number; head: Buffer } | null> {
  const res = await request("GET", key, { Range: "bytes=0-15" });
  if (res.status === 206) {
    const total = /\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1];
    if (total === undefined) throw new Error("Storage answered without the object's size");
    return { bytes: Number(total), head: Buffer.from(await res.arrayBuffer()) };
  }
  await res.body?.cancel();
  if (res.status === 404) return null;
  if (res.status === 416) return { bytes: 0, head: Buffer.alloc(0) }; // an empty object has no first byte
  throw new Error(`Storage answered ${res.status}`);
}

export async function readObject(key: string): Promise<Buffer> {
  const res = await request("GET", key);
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`Storage answered ${res.status}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

/** Stores bytes this server has itself. */
export async function putObject(key: string, file: { contentType: string; body: Buffer }): Promise<void> {
  const { url, headers } = uploadUrl(key, { contentType: file.contentType, bytes: file.body.length }, 60_000);
  const res = await fetch(url, {
    method: "PUT",
    headers,
    body: new Uint8Array(file.body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  await res.body?.cancel();
  if (!res.ok) throw new Error(`Storage answered ${res.status}`);
}

/** Deletes an object. One that's already gone is fine. */
export async function deleteObject(key: string): Promise<void> {
  const res = await request("DELETE", key);
  await res.body?.cancel();
  if (!res.ok && res.status !== 404) throw new Error(`Storage answered ${res.status}`);
}
