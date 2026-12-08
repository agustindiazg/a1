// Just enough IndexedDB for web/src/lib/offline.ts, kept in a Disk that outlives a page (a reload
// finds what the last page saved). Values are cloned like the real thing; getAll returns key order.

export type Disk = { stores: Map<string, Map<string, unknown>>; storage: Map<string, string> };

export const newDisk = (): Disk => ({ stores: new Map(), storage: new Map() });

type Handler = (() => void) | null;
type FakeRequest = { result: unknown; error: null; onsuccess: Handler; onerror: Handler; onupgradeneeded: Handler };

function request(produce: () => unknown, beforeSuccess?: (req: FakeRequest) => void): FakeRequest {
  const req: FakeRequest = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
  // Like IndexedDB, the outcome arrives after the caller has attached its handlers.
  queueMicrotask(() => {
    beforeSuccess?.(req);
    req.result = produce();
    req.onsuccess?.();
  });
  return req;
}

function keyOf(value: unknown, keyPath: string | null, key: unknown): string {
  if (keyPath !== null && typeof value === "object" && value !== null) return String(Reflect.get(value, keyPath));
  return String(key);
}

function objectStore(disk: Disk, name: string, keyPaths: Map<string, string | null>) {
  const data = (): Map<string, unknown> => {
    const existing = disk.stores.get(name);
    if (existing) return existing;
    const created = new Map<string, unknown>();
    disk.stores.set(name, created);
    return created;
  };
  const keyPath = keyPaths.get(name) ?? null;
  return {
    put: (value: unknown, key?: unknown) =>
      request(() => {
        data().set(keyOf(value, keyPath, key), structuredClone(value));
      }),
    get: (key: unknown) => request(() => structuredClone(data().get(String(key)))),
    getAll: () => request(() => [...data().entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => structuredClone(v))),
    delete: (key: unknown) =>
      request(() => {
        data().delete(String(key));
      }),
    clear: () => request(() => data().clear()),
  };
}

/** An `indexedDB` global backed by `disk`. */
export function fakeIndexedDb(disk: Disk) {
  const keyPaths = new Map<string, string | null>([["outbox", "opId"]]);
  const db = {
    objectStoreNames: { contains: (name: string) => disk.stores.has(name) },
    createObjectStore: (name: string, options?: { keyPath?: string }) => {
      keyPaths.set(name, options?.keyPath ?? null);
      disk.stores.set(name, disk.stores.get(name) ?? new Map());
    },
    transaction: () => ({ objectStore: (name: string) => objectStore(disk, name, keyPaths) }),
  };
  return {
    open: () =>
      request(
        () => db,
        (req) => {
          req.result = db;
          req.onupgradeneeded?.();
        },
      ),
  };
}
