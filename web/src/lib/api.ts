import type { ApiError } from "../../../shared/types.ts";

export class UnauthorizedError extends Error {}

/** A response the server rejected (4xx/5xx). `status` lets forms show e.g. a 409 inline. */
export class ApiRequestError extends Error {
  readonly status: number;
  /** The whole error body, for responses that carry more than a message (e.g. the current note on a 409). */
  readonly data: unknown;
  constructor(message: string, status: number, data: unknown = null) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorized = fn;
}

/** A body sent as-is (not JSON), like image bytes for PUT /api/me/avatar. */
export type RawBody = { raw: Blob; contentType: string };

function isRaw(body: unknown): body is RawBody {
  return typeof body === "object" && body !== null && "raw" in body && (body as RawBody).raw instanceof Blob;
}

export async function api<T = void>(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
  { signal }: { signal?: AbortSignal } = {},
): Promise<T> {
  const raw = isRaw(body);
  const res = await fetch(path, {
    method,
    signal: signal ?? null,
    headers: body === undefined ? {} : { "Content-Type": raw ? body.contentType : "application/json" },
    body: body === undefined ? null : raw ? body.raw : JSON.stringify(body),
    credentials: "same-origin",
  });
  // A wrong *current* password is a 401 too, but it doesn't mean the session is gone.
  // (DELETE /api/me answers a wrong password with 403, so a 401 there really means signed out.)
  const passwordCheck = path === "/api/login" || path === "/api/me/password";
  if (res.status === 401 && !passwordCheck) {
    onUnauthorized();
    throw new UnauthorizedError("Not signed in");
  }
  const data: unknown = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new ApiRequestError((data as ApiError | null)?.error ?? `Request failed (${res.status})`, res.status, data);
  return data as T;
}
