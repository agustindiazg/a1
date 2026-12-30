// A simulated browser page running the real web store (web/src/lib/store.ts, bundled with its
// imports by Vite) in its own vm context. Its clock, network, storage and live stream are the
// World's, so a run is deterministic; a reload is a new page on the same Disk.
import { createContext, Script, runInContext, type Context } from "node:vm";
import { build } from "vite";
import type { State } from "../../web/src/lib/store.ts";
import type { ShownToast } from "./toaster-stub.ts";
import { fakeIndexedDb, type Disk } from "./fake-idb.ts";

const ROOT = new URL("../../", import.meta.url).pathname;

/** The store bundled as one script that sets `A1Page` (see page-entry.ts), built once per process. */
let script: Promise<Script> | null = null;
export function storeScript(): Promise<Script> {
  script ??= build({
    configFile: false,
    logLevel: "silent",
    root: ROOT,
    resolve: {
      alias: [
        { find: /^@\/components\/ui\/toaster$/, replacement: `${ROOT}test/model/toaster-stub.ts` },
        { find: /^@\//, replacement: `${ROOT}web/src/` },
      ],
    },
    define: {
      "import.meta.env.DEV": "true",
      "import.meta.env.VITE_A1_INVARIANTS": '"1"',
      "import.meta.env.VITE_APP_ENV": "undefined",
      "process.env.NODE_ENV": '"production"',
      __APP_BUILD_ID__: '"model"',
    },
    build: { write: false, minify: false, lib: { entry: `${ROOT}test/model/page-entry.ts`, formats: ["iife"], name: "A1Page" } },
  }).then((out) => {
    const outputs = Array.isArray(out) ? out : [out];
    const chunk = outputs.flatMap((o) => ("output" in o ? o.output : [])).find((c) => c.type === "chunk");
    if (chunk?.type !== "chunk") throw new Error("Vite produced no store bundle");
    return new Script(chunk.code, { filename: "a1-store.bundle.js" });
  });
  return script;
}

/** What a page offers the World to plug its pieces in. */
export type PageHooks = {
  id: number;
  disk: Disk;
  online: () => boolean;
  now: () => number;
  setTimer: (run: () => void, ms: number, every: number | null) => number;
  clearTimer: (id: number) => void;
  fetch: (path: string, init: { method?: string; body?: unknown }) => Promise<unknown>;
  eventSource: (url: string) => object;
  randomUUID: () => string;
};

export type PageApi = {
  actions: {
    boot(): Promise<void>;
    addTask(projectId: number, title: string, opts?: { subtasks?: string[] }): Promise<boolean>;
    updateTask(id: number, patch: { title?: string; done?: boolean }): Promise<boolean>;
    checkTask(id: number, done: boolean): void;
    addSubtask(taskId: number, title: string): Promise<boolean>;
    addSubtasksBulk(taskId: number, titles: string[]): Promise<number>;
    updateSubtask(taskId: number, subtaskId: number, patch: { title?: string; done?: boolean }): Promise<boolean>;
    deleteSubtask(taskId: number, subtaskId: number): Promise<void>;
    promoteSubtask(taskId: number, subtaskId: number): Promise<void>;
    addReminder(taskId: number, input: { offsetMinutes?: number | null; remindAt?: number }): Promise<unknown>;
    deleteReminder(reminderId: number): Promise<void>;
    snoozeReminder(reminderId: number, minutes?: number): Promise<void>;
    deleteTask(id: number): Promise<void>;
    restoreTask(id: number): Promise<void>;
    openImageComposer(projectId: number | null, file: File | null): void;
  };
  getState(): State;
  shownToasts(): readonly ShownToast[];
};

function isPageApi(value: unknown): value is PageApi {
  return typeof value === "object" && value !== null && "actions" in value && "getState" in value;
}

/** Browser globals the store and its imports touch, minus the World's pieces. */
function browserGlobals(hooks: PageHooks, events: EventTarget, docEvents: EventTarget) {
  const location = { pathname: `/projects/1`, search: "", hash: "", origin: "http://model.test", href: "http://model.test/projects/1", host: "model.test", hostname: "model.test" };
  const setPath = (_s: unknown, _t: unknown, url?: string | URL | null) => {
    if (url) location.pathname = new URL(String(url), location.origin).pathname;
  };
  const media = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} });
  return {
    location,
    history: { state: null, pushState: setPath, replaceState: setPath, back: () => {} },
    navigator: { get onLine() { return hooks.online(); }, userAgent: "model", language: "en-US", languages: ["en-US"] },
    document: {
      visibilityState: "visible",
      title: "",
      documentElement: { dataset: {}, style: { setProperty: () => {} }, classList: { add: () => {}, remove: () => {}, toggle: () => {} }, setAttribute: () => {} },
      addEventListener: docEvents.addEventListener.bind(docEvents),
      dispatchEvent: docEvents.dispatchEvent.bind(docEvents),
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    localStorage: {
      getItem: (k: string) => hooks.disk.storage.get(k) ?? null,
      setItem: (k: string, v: string) => void hooks.disk.storage.set(k, String(v)),
      removeItem: (k: string) => void hooks.disk.storage.delete(k),
    },
    matchMedia: media,
    indexedDB: fakeIndexedDb(hooks.disk),
    crypto: { randomUUID: hooks.randomUUID },
    setTimeout: (run: () => void, ms = 0) => hooks.setTimer(run, ms, null),
    clearTimeout: (id: number) => hooks.clearTimer(id),
    setInterval: (run: () => void, ms = 0) => hooks.setTimer(run, ms, ms),
    clearInterval: (id: number) => hooks.clearTimer(id),
    requestAnimationFrame: (run: () => void) => hooks.setTimer(run, 16, null),
    fetch: hooks.fetch,
    // Called with `new` by the store: a constructor that returns the World's stream object.
    EventSource: Object.assign(function EventSource(url: string): object {
      return hooks.eventSource(url);
    }, { CONNECTING: 0, OPEN: 1, CLOSED: 2 }),
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    queueMicrotask,
    AbortController,
    structuredClone,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Intl,
    console: { log: () => {}, info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  };
}

/**
 * `npm run mutation` (StrykerJS) picks the mutant to switch on from process.env, which code in this
 * vm can't see: hand the store the same choice through Stryker's global namespace.
 */
function mutationGlobals(): Record<string, unknown> {
  const activeMutant = process.env["__STRYKER_ACTIVE_MUTANT__"];
  return activeMutant === undefined ? {} : { __stryker__: { activeMutant } };
}

/** `events` are the window's (online, offline), `docEvents` the document's (visibilitychange). */
export type Page = { id: number; api: PageApi; context: Context; events: EventTarget; docEvents: EventTarget; errors: string[] };

/** Starts a page: evaluates the store in a fresh context. Call `api.actions.boot()` to load the app. */
export async function openPage(hooks: PageHooks): Promise<Page> {
  const events = new EventTarget();
  const docEvents = new EventTarget();
  const errors: string[] = [];
  const context = createContext({ ...browserGlobals(hooks, events, docEvents), ...mutationGlobals(), reportError: (err: unknown) => errors.push(String(err)) });
  runInContext(
    `globalThis.window = globalThis; globalThis.self = globalThis;
     const RealDate = Date;
     globalThis.Date = class extends RealDate { constructor(...a) { if (a.length === 0) super(__now()); else super(...a); } static now() { return __now(); } };`,
    Object.assign(context, { __now: hooks.now }),
  );
  (await storeScript()).runInContext(context);
  const api: unknown = runInContext("A1Page", context);
  if (!isPageApi(api)) throw new Error("The store bundle didn't expose A1Page");
  return { id: hooks.id, api, context, events, docEvents, errors };
}
