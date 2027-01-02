import type { IncomingMessage, ServerResponse } from "node:http";
import { StringDecoder } from "node:string_decoder";
import { isRecord } from "../shared/decode.ts";

export class HttpError extends Error {
  status: number;
  headers: Record<string, string> | undefined;
  /** Extra fields sent next to `error` (e.g. the current note on a 409). */
  extra: Record<string, unknown> | undefined;
  constructor(status: number, message: string, headers?: Record<string, string>, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.headers = headers;
    this.extra = extra;
  }
}

export function json(res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
}

/** To a signed storage URL. Not cached: each view checks access again. The file is cached under the URL it leads to. */
export function redirectToFile(res: ServerResponse, url: string): void {
  res.writeHead(302, { Location: url, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  res.end();
}

/**
 * JSON bodies are read by the router BEFORE it authorizes the request (see createServer), so a
 * route's permission checks run against the database as it is once the whole request has arrived.
 * Otherwise a slow body could land after the account was deleted (or lost access) and still write.
 */
const prereadBodies = new WeakMap<IncomingMessage, Record<string, unknown>>();

export async function prereadJson(req: IncomingMessage, maxChars?: number): Promise<void> {
  prereadBodies.set(req, await parseJsonBody(req, maxChars));
}

export async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const preread = prereadBodies.get(req);
  if (preread) return preread;
  return parseJsonBody(req);
}

async function parseJsonBody(req: IncomingMessage, maxChars = 64_000): Promise<Record<string, unknown>> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) throw new HttpError(415, "Expected JSON");
  // One decoder for the whole body: a character split between two chunks must not become "\uFFFD\uFFFD".
  const decoder = new StringDecoder("utf8");
  let raw = "";
  for await (const chunk of req as AsyncIterable<Buffer>) {
    raw += decoder.write(chunk);
    if (raw.length > maxChars) throw new HttpError(413, "Body too large");
  }
  raw += decoder.end();
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!isRecord(parsed)) throw new Error();
    return parsed;
  } catch {
    throw new HttpError(400, "Invalid JSON");
  }
}

/** Reads a raw (non-JSON) body, refusing anything past `max` bytes with 413. */
export async function readRaw(req: IncomingMessage, max: number): Promise<Buffer> {
  const tooBig = () => new HttpError(413, `Body too large (max ${max} bytes)`, { Connection: "close" });
  if (Number(req.headers["content-length"] ?? 0) > max) throw tooBig();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    if (!Buffer.isBuffer(chunk)) throw new TypeError("Expected a binary request stream");
    size += chunk.length;
    if (size > max) throw tooBig();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Escapes text for HTML element content and double-quoted attributes. */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
