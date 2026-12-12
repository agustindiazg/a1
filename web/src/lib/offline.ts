// Zero-dependency IndexedDB storage for offline snapshot caching and write outbox.

import type { Snapshot } from "../../../shared/types.ts";

const DB_NAME = "a1-todo-offline";
const DB_VERSION = 1;
const SNAPSHOT_STORE = "kv";
const OUTBOX_STORE = "outbox";
const SNAPSHOT_KEY = "snapshot";

export type OutboxOp = {
  opId: string;
  method: "POST" | "PATCH" | "DELETE";
  path: string;
  body?: unknown;
  /** Temporary negative task id assigned optimistically while offline. */
  tempTaskId?: number;
  /** Temporary negative subtask id of a subtask added to a task whose creation is queued too (older ops; newer ones have `tempSubtaskIds`). */
  tempSubtaskId?: number;
  /** Temporary negative ids of the subtasks an add made here is to create, in the order of the request's titles. */
  tempSubtaskIds?: number[];
  /** Temporary negative id of the reminder an add made here is to create. */
  tempReminderId?: number;
  createdAt: number;
};

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) db.createObjectStore(SNAPSHOT_STORE);
        if (!db.objectStoreNames.contains(OUTBOX_STORE)) db.createObjectStore(OUTBOX_STORE, { keyPath: "opId" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function reqPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveCachedSnapshot(snap: Snapshot): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(SNAPSHOT_STORE, "readwrite");
    await reqPromise(tx.objectStore(SNAPSHOT_STORE).put(snap, SNAPSHOT_KEY));
  } catch {
    // ignore quota / private mode failures
  }
}

export async function loadCachedSnapshot(): Promise<Snapshot | null> {
  const db = await openDb();
  if (!db) return null;
  try {
    const tx = db.transaction(SNAPSHOT_STORE, "readonly");
    const snap = await reqPromise<Snapshot | undefined>(tx.objectStore(SNAPSHOT_STORE).get(SNAPSHOT_KEY));
    // A cache saved by an older version of the app (e.g. "lists" before they became projects) is
    // ignored; the server's snapshot replaces it moments later.
    if (!snap || !snap.user || !Array.isArray(snap.projects) || !Array.isArray(snap.tasks)) return null;
    return snap;
  } catch {
    return null;
  }
}

export async function enqueueOutbox(op: OutboxOp): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(OUTBOX_STORE, "readwrite");
    await reqPromise(tx.objectStore(OUTBOX_STORE).put(op));
  } catch {
    // ignore
  }
}

export async function projectOutbox(): Promise<OutboxOp[]> {
  const db = await openDb();
  if (!db) return [];
  try {
    const tx = db.transaction(OUTBOX_STORE, "readonly");
    const ops = await reqPromise<OutboxOp[]>(tx.objectStore(OUTBOX_STORE).getAll());
    return ops.sort((a, b) => a.createdAt - b.createdAt);
  } catch {
    return [];
  }
}

export async function removeOutboxOp(opId: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(OUTBOX_STORE, "readwrite");
    await reqPromise(tx.objectStore(OUTBOX_STORE).delete(opId));
  } catch {
    // ignore
  }
}

export async function clearOfflineData(): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction([SNAPSHOT_STORE, OUTBOX_STORE], "readwrite");
    tx.objectStore(SNAPSHOT_STORE).clear();
    tx.objectStore(OUTBOX_STORE).clear();
  } catch {
    // ignore
  }
}

export function isNetworkError(err: unknown): boolean {
  // `onLine` is false only when the browser knows it's offline (it's missing outside browsers).
  return err instanceof TypeError || (navigator as { onLine?: boolean }).onLine === false;
}

export function newOpId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
