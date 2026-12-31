// Shared helpers for end-to-end tests: start a real server, cookie-jar clients, SSE subscriptions.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { Me, Project, SavedLink, ServerEventName, ServerEvents, Snapshot } from "../shared/types.ts";

export const PW = "password123";

export type TestServer = { base: string; stop: () => Promise<void> };

export async function startServer(databasePath = ":memory:", env: Record<string, string> = {}): Promise<TestServer> {
  // PORT=0: the OS picks a free port, so test files running in parallel never collide.
  const proc = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "server/index.ts"], {
    env: { ...process.env, PORT: "0", DATABASE_PATH: databasePath, ...env },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const [first] = await once(proc.stdout, "data");
  const port = /localhost:(\d+)/.exec(String(first))?.[1];
  if (!port) throw new Error(`Unexpected server output: ${String(first)}`);
  return {
    base: `http://localhost:${port}`,
    stop: async () => {
      if (proc.exitCode !== null) return;
      proc.kill();
      await once(proc, "exit");
    },
  };
}

export type Res<T> = { status: number; body: T; headers: Headers };
export type Client = (<T = unknown>(method: string, path: string, body?: unknown) => Promise<Res<T>>) & {
  cookie: string;
  /** Sends a raw (non-JSON) body. */
  raw: <T = unknown>(method: string, path: string, bytes: Uint8Array, contentType: string) => Promise<Res<T>>;
  /** Fetches without parsing the body (e.g. images). */
  fetch: (path: string) => Promise<Response>;
};

export function client(base: string, userAgent = "test-agent"): Client {
  const handle = async (res: Response) => {
    const set = res.headers.get("set-cookie");
    if (set) call.cookie = set.split(";")[0] ?? "";
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
  };
  const call = (async (method: string, path: string, body?: unknown) =>
    handle(await fetch(base + path, {
      method,
      headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), cookie: call.cookie, "user-agent": userAgent },
      body: body === undefined ? null : JSON.stringify(body),
    }))) as Client;
  call.cookie = "";
  call.raw = (async (method: string, path: string, bytes: Uint8Array, contentType: string) =>
    handle(await fetch(base + path, {
      method,
      headers: { "Content-Type": contentType, cookie: call.cookie, "user-agent": userAgent },
      body: bytes,
    })));
  call.fetch = (path) => fetch(base + path, { headers: { cookie: call.cookie, "user-agent": userAgent } });
  return call;
}

/** Signs up `username` and returns its cookie client, user id and starter project id. */
export async function newAccount(base: string, username: string, userAgent?: string) {
  const c = client(base, userAgent);
  const res = await c("POST", "/api/signup", { username, password: PW });
  if (res.status !== 200) throw new Error(`signup ${username}: ${res.status} ${JSON.stringify(res.body)}`);
  const { body } = await c<Snapshot>("GET", "/api/state");
  const project = body.projects[0];
  if (!project) throw new Error(`signup ${username}: no starter project`);
  return { c, id: body.user.id, username, projectId: project.id };
}

/** Starts a guest account, which has no projects, and creates its first one. */
export async function newGuest(base: string) {
  const c = client(base);
  const res = await c("POST", "/api/guest");
  if (res.status !== 200) throw new Error(`guest: ${res.status} ${JSON.stringify(res.body)}`);
  const project = await c<Project>("POST", "/api/projects", { name: "Guest project" });
  if (project.status !== 201) throw new Error(`guest project: ${project.status} ${JSON.stringify(project.body)}`);
  const { body } = await c<Me>("GET", "/api/me");
  return { c, id: body.id, projectId: project.body.id, username: body.username };
}

/** Saves a link to a picture on this machine and waits until the server (with LINK_PREVIEWS=local) has its preview. */
export async function saveLinkWithPreview(c: Client, projectId: number): Promise<SavedLink> {
  const png = Buffer.alloc(33);
  png.write("\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "latin1");
  png.writeUInt32BE(1200, 16);
  png.writeUInt32BE(630, 20);
  const site = createServer((_req, res) => void res.setHeader("Content-Type", "image/png").end(png)).listen(0, "127.0.0.1");
  await once(site, "listening");
  try {
    const address = site.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP server");
    const { id } = (await c<SavedLink>("POST", "/api/links", { url: `http://127.0.0.1:${address.port}/lamp.png`, projectId })).body;
    for (let i = 0; i < 200; i++) {
      const link = (await c<SavedLink[]>("GET", "/api/links")).body.find((l) => l.id === id);
      if (link?.preview) return link;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("The link never got its preview");
  } finally {
    site.closeAllConnections();
    site.close();
  }
}

/** Raw fetch as an API token (JSON body when given). */
export function asToken(base: string, secret: string) {
  return (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(base + path, {
      method,
      headers: { Authorization: `Bearer ${secret}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body === undefined ? null : JSON.stringify(body),
    });
}

type Received = { [K in ServerEventName]: { type: K; data: ServerEvents[K] } }[ServerEventName];

export async function subscribe(base: string, cookie: string, lastEventId?: string, extra?: Record<string, string>) {
  const ctrl = new AbortController();
  const headers: Record<string, string> = { cookie, ...(lastEventId && { "last-event-id": lastEventId }), ...extra };
  const res = await fetch(`${base}/api/events`, { headers, signal: ctrl.signal });
  if (res.status !== 200) throw new Error(`SSE connect failed: ${res.status}`);
  const received: Received[] = [];
  const rawLog: string[] = [];
  let ended = false;
  let lastSeenId: string | undefined;
  const onBlock = (block: string) => {
    rawLog.push(block);
    lastSeenId = block.match(/^id: (.*)$/m)?.[1] ?? lastSeenId;
    const type = block.match(/^event: (.*)$/m)?.[1];
    const data = block.match(/^data: (.*)$/m)?.[1];
    if (type && data) received.push({ type, data: JSON.parse(data) } as Received);
  };
  void (async () => {
    const decoder = new TextDecoder();
    let buf = "";
    try {
      for await (const chunk of res.body!) {
        buf += decoder.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          onBlock(block);
        }
      }
      ended = true; // the server closed the stream
    } catch {
      // aborted
    }
  })();
  const waitFor = async (cond: () => boolean, what: string, ms = 2000) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (cond()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`Timed out waiting for ${what}`);
  };
  return {
    close: () => ctrl.abort(),
    /** Everything received so far, verbatim (to assert something never leaked). */
    raw: () => rawLog.join("\n\n"),
    ended: () => ended,
    lastId: () => lastSeenId,
    waitEnded: (ms = 2000) => waitFor(() => ended, "the server to end the stream", ms),
    async next<K extends ServerEventName>(type: K, pred: (data: ServerEvents[K]) => boolean = () => true, ms = 2000) {
      let hit: ServerEvents[K] | undefined;
      await waitFor(() => {
        const i = received.findIndex((e) => e.type === type && pred(e.data as ServerEvents[K]));
        if (i < 0) return false;
        hit = received.splice(i, 1)[0]!.data as ServerEvents[K];
        return true;
      }, `"${type}" event`, ms);
      return hit!;
    },
    async none<K extends ServerEventName>(type: K, pred: (data: ServerEvents[K]) => boolean = () => true, ms = 300) {
      await new Promise((r) => setTimeout(r, ms));
      const hit = received.find((e) => e.type === type && pred(e.data as ServerEvents[K]));
      if (hit) throw new Error(`Unexpected "${type}" event: ${JSON.stringify(hit.data)}`);
    },
  };
}

/** Calls one MCP tool as an API token; `text` is the first content block (the error message on errors). */
export function mcpTool(base: string, secret: string) {
  return async <T = Record<string, unknown>>(name: string, args: Record<string, unknown>) => {
    const res = await asToken(base, secret)("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    const body: { result: { isError?: boolean; structuredContent?: T; content: { text: string }[] } } = JSON.parse(await res.text());
    return { isError: Boolean(body.result.isError), text: body.result.content[0]?.text ?? "", data: body.result.structuredContent };
  };
}
