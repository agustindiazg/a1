// Records what the contract scenarios send and get back, per endpoint, as shapes (see shape.ts).
import type { Client, Res } from "../helpers.ts";
import { shapeOf, type Shape } from "./shape.ts";

export type Exchange = { status: number; request: Shape | null; response: Shape };

/** "PATCH /api/tasks/12?x=1" → "PATCH /api/tasks/:id" (the form swift-api.ts reads from Swift). */
export function routeKey(method: string, path: string): string {
  return `${method} ${path.replace(/\?.*$/, "").replace(/\/\d+(?=\/|$)/g, "/:id")}`;
}

export class Recorder {
  readonly endpoints = new Map<string, Exchange[]>();
  readonly base: string;

  constructor(base: string) {
    this.base = base;
  }

  add(key: string, exchange: Exchange): void {
    this.endpoints.set(key, [...(this.endpoints.get(key) ?? []), exchange]);
  }

  /** Sends a JSON request ("PATCH /api/…") as `c` and records it under its route (or `route`, for non-numeric ids). */
  async call<T = unknown>(c: Client, request: string, body?: unknown, route?: string): Promise<Res<T>> {
    const [method = "", path = ""] = request.split(" ");
    const res = await c<T>(method, path, body);
    this.add(route ?? routeKey(method, path), { status: res.status, request: body === undefined ? null : shapeOf(body), response: shapeOf(res.body) });
    return res;
  }

  /** A response that isn't JSON (an image, a stream, a redirect the app follows itself): its status and content type. */
  async fetchRaw(c: Client, path: string, signal?: AbortSignal): Promise<Response> {
    const res = await fetch(this.base + path, { headers: { cookie: c.cookie }, redirect: "manual", ...(signal ? { signal } : {}) });
    this.add(routeKey("GET", path), { status: res.status, request: null, response: res.headers.get("content-type") ?? "none" });
    return res;
  }

  /** A raw-bytes upload (a photo): its content type as the request shape. */
  async upload<T = unknown>(c: Client, request: string, bytes: Uint8Array, contentType: string): Promise<Res<T>> {
    const [method = "", path = ""] = request.split(" ");
    const res: Res<T> = await c.raw(method, path, bytes, contentType);
    this.add(routeKey(method, path), { status: res.status, request: contentType, response: shapeOf(res.body) });
    return res;
  }
}
