// Transport for the signed-in page. EventSource retries transient errors itself.
// Once it permanently closes, check the session before opening a replacement.
import type { ServerEventName, ServerEvents } from "../../../shared/types.ts";
import { isRecord } from "../../../shared/decode.ts";

export type LiveHandlers = { [K in ServerEventName]: (data: ServerEvents[K]) => void };
export type ConnectionStatus = "connecting" | "live" | "offline";

type SyncHooks = {
  handlers: LiveHandlers;
  ready(): boolean;
  status(value: ConnectionStatus): void;
  drain(): Promise<boolean>;
  loadSnapshot(signal: AbortSignal): Promise<void>;
  signedOut(): void;
  reconnected(): void;
};

function isEventName(handlers: LiveHandlers, name: string): name is ServerEventName {
  return Object.hasOwn(handlers, name);
}

function dispatch<K extends ServerEventName>(handlers: LiveHandlers, type: K, event: Event): void {
  if (!("data" in event) || typeof event.data !== "string") return;
  const data: ServerEvents[K] = JSON.parse(event.data);
  if (isRecord(data)) handlers[type](data);
}

export class LiveSync {
  private readonly hooks: SyncHooks;
  private source: EventSource | null = null;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private connectedBefore = false;
  private refresh: AbortController | null = null;

  constructor(hooks: SyncHooks) {
    this.hooks = hooks;
    addEventListener("online", () => {
      if (hooks.ready()) this.connect();
    });
    addEventListener("offline", () => hooks.status("offline"));
    // Mobile browsers freeze background tabs. Catch up when this page is visible again.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && hooks.ready()) this.resume();
    });
  }

  private resume(): void {
    if (!navigator.onLine) return this.hooks.status("offline");
    if (!this.source || this.source.readyState === EventSource.CLOSED) this.connect();
    else this.resync();
  }

  private closeSource(): void {
    clearTimeout(this.retry);
    this.refresh?.abort();
    this.source?.close();
    this.source = null;
  }

  disconnect(): void {
    this.closeSource();
    this.connectedBefore = false;
  }

  connect(): void {
    if (!navigator.onLine) return this.hooks.status("offline");
    this.closeSource();
    this.hooks.status("connecting");
    const source = new EventSource("/api/events");
    this.source = source;
    source.onopen = () => {
      if (source !== this.source) return;
      this.hooks.status("live");
      this.resync();
      if (this.connectedBefore) this.hooks.reconnected();
      this.connectedBefore = true;
    };
    source.onerror = () => {
      if (source !== this.source) return;
      this.connectedBefore = true;
      this.hooks.status(navigator.onLine ? "connecting" : "offline");
      if (source.readyState === EventSource.CLOSED && navigator.onLine) void this.checkSession(source);
    };
    const { handlers } = this.hooks;
    for (const name of Object.keys(handlers)) {
      if (!isEventName(handlers, name)) continue;
      source.addEventListener(name, (event) => {
        if (source === this.source) dispatch(handlers, name, event);
      });
    }
  }

  private resync(): void {
    this.refresh?.abort();
    const controller = new AbortController();
    this.refresh = controller;
    void this.hooks.drain().then(() => {
      if (!controller.signal.aborted) return this.hooks.loadSnapshot(controller.signal).catch(() => {});
    });
  }

  private async checkSession(source: EventSource): Promise<void> {
    // Only the status matters here: ask for the smallest signed-in answer, not the whole snapshot.
    const response = await fetch("/api/me", { credentials: "same-origin" }).catch(() => null);
    // A replacement stream or sign-out can win the race with this probe or its retry.
    if (source !== this.source) return;
    if (response?.status === 401) return this.hooks.signedOut();
    clearTimeout(this.retry);
    this.retry = setTimeout(() => {
      if (source === this.source && this.hooks.ready()) this.connect();
    }, 3000);
  }
}
