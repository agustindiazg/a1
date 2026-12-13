// The world one model-test run happens in: a virtual clock, the fake server, the network between
// them (requests can be held, served out of order, or cut), the device's disk, and the open page.
import type { ServerEventName, ServerEvents } from "../../shared/types.ts";
import { runInContext } from "node:vm";
import { Clock, drain } from "./clock.ts";
import { FakeServer, type LiveEvent, type Reply } from "./fake-server.ts";
import { newDisk } from "./fake-idb.ts";
import { openPage, type Page } from "./page.ts";

export type Exchange = {
  seq: number;
  page: number;
  method: string;
  path: string;
  body: unknown;
  /** Set once the server has handled it; the reply still waits to be delivered. */
  reply: Reply | null;
  resolve: (response: unknown) => void;
  reject: (reason: unknown) => void;
};

type Stream = { page: number; source: FakeEventSource };

class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = FakeEventSource.CONNECTING;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private readonly listeners = new Map<string, ((event: { data: string }) => void)[]>();

  addEventListener(type: string, listener: (event: { data: string }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  close(): void {
    this.readyState = FakeEventSource.CLOSED;
  }

  emit(type: string, data: unknown): void {
    if (this.readyState !== FakeEventSource.OPEN) return;
    for (const listener of this.listeners.get(type) ?? []) listener({ data: JSON.stringify(data) });
  }
}

/** A seeded UUID source: like crypto.randomUUID, the order of ids says nothing about their age. */
function uuids(seed: number): () => string {
  let state = seed >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0).toString(16).padStart(8, "0");
  };
  return () => `${next()}-${next().slice(0, 4)}-4${next().slice(0, 3)}-8${next().slice(0, 3)}-${next()}${next().slice(0, 4)}`;
}

export class World {
  readonly clock = new Clock();
  readonly server = new FakeServer();
  readonly disk = newDisk();
  online = true;
  page: Page | null = null;
  /** Every page opened in this run (a reload opens a new one). */
  readonly history: Page[] = [];
  private pages = 0;
  private seq = 0;
  private readonly pending: Exchange[] = [];
  private readonly streams: Stream[] = [];
  private readonly randomUUID: () => string;

  constructor(seed: number) {
    this.randomUUID = uuids(seed);
  }

  /** Requests sent and not yet answered, oldest first. */
  get inFlight(): readonly Exchange[] {
    return this.pending;
  }

  /** Opens the app (again): the old page, its timers, stream and unanswered requests are gone. */
  async open(): Promise<Page> {
    if (this.page) this.closePage(this.page.id);
    const id = ++this.pages;
    const page = await openPage({
      id,
      disk: this.disk,
      online: () => this.online,
      now: () => this.clock.now,
      setTimer: (run, ms, every) => this.clock.set(id, run, ms, every),
      clearTimer: (timer) => this.clock.clear(timer),
      fetch: (path, init) => this.fetch(id, path, init),
      eventSource: () => this.connectStream(id),
      randomUUID: this.randomUUID,
    });
    this.page = page;
    this.history.push(page);
    void page.api.actions.boot();
    await this.clock.advance(0);
    return page;
  }

  private closePage(id: number): void {
    this.clock.dropOwner(id);
    for (const stream of this.streams.filter((s) => s.page === id)) stream.source.close();
    // Its requests: those the server hasn't seen never arrive; answers to the others are lost.
    for (let i = this.pending.length - 1; i >= 0; i--) {
      if (this.pending[i]?.page === id) this.pending.splice(i, 1);
    }
  }

  private fetch(page: number, path: string, init: { method?: string; body?: unknown }): Promise<unknown> {
    if (!this.online) return Promise.reject(this.networkError(page));
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    return new Promise((resolve, reject) => {
      this.pending.push({ seq: ++this.seq, page, method: init.method ?? "GET", path, body, reply: null, resolve, reject });
    });
  }

  private networkError(page: number): unknown {
    // The page's own TypeError, as `err instanceof TypeError` in the page expects.
    return this.page?.id === page ? runInContext('new TypeError("Failed to fetch")', this.page.context) : new TypeError("Failed to fetch");
  }

  private connectStream(page: number): FakeEventSource {
    const source = new FakeEventSource();
    this.streams.push({ page, source });
    this.clock.set(page, () => this.openStream(source), 0);
    return source;
  }

  private openStream(source: FakeEventSource): void {
    if (source.readyState === FakeEventSource.CLOSED) return;
    if (!this.online) {
      source.onerror?.();
      return;
    }
    source.readyState = FakeEventSource.OPEN;
    source.onopen?.();
  }

  /** A change from another device, independent of this page's HTTP responses. */
  emit<K extends ServerEventName>(name: K, payload: ServerEvents[K]): void {
    for (const { source } of this.streams) source.emit(name, payload);
  }

  /** A permanent stream error. Unlike going offline, EventSource will not retry it itself. */
  closeStream(): void {
    const source = this.streams.at(-1)?.source;
    if (!source || source.readyState !== FakeEventSource.OPEN) throw new Error("No live connection");
    source.close();
    source.onerror?.();
  }

  private broadcast(events: LiveEvent[]): void {
    for (const { page, source } of this.streams) {
      for (const e of events) this.clock.set(page, () => source.emit(e.event, e.data), 0);
    }
  }

  /** The server handles the oldest request it hasn't seen (requests arrive in the order sent). */
  process(): boolean {
    const exchange = this.pending.find((e) => e.reply === null);
    if (!exchange) return false;
    const { reply, events } = this.server.handle(exchange, this.clock.now);
    exchange.reply = reply;
    this.broadcast(events);
    return true;
  }

  /** The server turns down (400) the oldest request `match` picks that it hasn't handled yet, as if it had refused it. */
  reject(match: (request: Exchange) => boolean): boolean {
    const exchange = this.pending.find((e) => e.reply === null && match(e));
    if (!exchange) return false;
    exchange.reply = { status: 400, body: { error: "Rejected" } };
    return true;
  }

  /** The connection fails for the oldest request `match` picks (the others are unaffected, and the device stays online). */
  cut(match: (request: Exchange) => boolean): boolean {
    const exchange = this.pending.find(match);
    if (!exchange) return false;
    this.pending.splice(this.pending.indexOf(exchange), 1);
    exchange.reject(this.networkError(exchange.page));
    return true;
  }

  /** Delivers the answer to the `pick`th handled request (answers can arrive in any order). */
  async respond(pick: number): Promise<boolean> {
    const handled = this.pending.filter((e) => e.reply !== null);
    const exchange = handled[pick % Math.max(1, handled.length)];
    if (!exchange?.reply) return false;
    this.pending.splice(this.pending.indexOf(exchange), 1);
    const { status, body } = exchange.reply;
    exchange.resolve({ status, ok: status >= 200 && status < 300, json: () => Promise.resolve(structuredClone(body)) });
    await this.clock.advance(0);
    return true;
  }

  /** Handles and answers everything in flight, and whatever that sets off, until the network is quiet. */
  async serveAll(): Promise<void> {
    for (let guard = 0; guard < 500 && this.pending.length > 0; guard++) {
      while (this.process());
      await this.respond(0);
    }
  }

  async goOffline(): Promise<void> {
    this.online = false;
    // Connections drop: whatever is in flight fails, handled or not.
    for (const exchange of this.pending.splice(0)) exchange.reject(this.networkError(exchange.page));
    for (const { source } of this.streams) {
      if (source.readyState === FakeEventSource.OPEN) {
        source.readyState = FakeEventSource.CONNECTING;
        source.onerror?.();
      }
    }
    this.page?.events.dispatchEvent(new Event("offline"));
    await this.clock.advance(0);
  }

  async goOnline(): Promise<void> {
    this.online = true;
    this.page?.events.dispatchEvent(new Event("online"));
    await this.clock.advance(0);
  }

  async settle(): Promise<void> {
    await drain();
    await this.clock.advance(0);
  }
}
