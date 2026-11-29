import { useSyncExternalStore } from "react";

export const APP_BUILD_ID = typeof __APP_BUILD_ID__ === "string" ? __APP_BUILD_ID__ : "dev";

export type PwaUpdateState = {
  buildId: string;
  serverBuildId: string | null;
  available: boolean;
  dismissed: boolean;
  checking: boolean;
  applying: boolean;
};

let state: PwaUpdateState = {
  buildId: APP_BUILD_ID,
  serverBuildId: null,
  available: false,
  dismissed: false,
  checking: false,
  applying: false,
};

const listeners = new Set<() => void>();
function emit() {
  for (const fn of listeners) fn();
}
function setState(patch: Partial<PwaUpdateState>) {
  state = { ...state, ...patch };
  emit();
}

let swRegistration: ServiceWorkerRegistration | null = null;
let initialized = false;
let lastCheckedAt = 0;
let inFlightCheck: Promise<"available" | "up-to-date" | "error"> | null = null;

const CHECK_THROTTLE_MS = 30_000;
const PERIODIC_CHECK_MS = 20 * 60 * 1000;

function markAvailable(serverBuildId: string | null = state.serverBuildId) {
  // Re-open the banner if an even newer build deploys after the user dismissed an older one.
  const newerBuild = Boolean(serverBuildId && serverBuildId !== state.serverBuildId);
  setState({
    available: true,
    serverBuildId,
    dismissed: newerBuild ? false : state.dismissed,
  });
}

function watchRegistration(reg: ServiceWorkerRegistration) {
  swRegistration = reg;
  if (reg.waiting && navigator.serviceWorker.controller) {
    markAvailable(state.serverBuildId);
  }
  reg.addEventListener("updatefound", () => {
    const installing = reg.installing;
    if (!installing) return;
    installing.addEventListener("statechange", () => {
      if (installing.state === "installed" && navigator.serviceWorker.controller) {
        markAvailable(state.serverBuildId);
      }
    });
  });
}

/**
 * Registers the service worker (in production) and checks for newer PWA builds on resume,
 * reconnect, and periodic intervals so installed iOS PWAs prompt cleanly to refresh.
 */
export function initPwaUpdater(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;

  if ("serviceWorker" in navigator && import.meta.env.PROD) {
    navigator.serviceWorker
      .register("/sw.js", { updateViaCache: "none" })
      .then(watchRegistration)
      .catch(() => {});
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void checkForPwaUpdate();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) void checkForPwaUpdate({ force: true });
  });
  window.addEventListener("online", () => {
    void checkForPwaUpdate();
  });

  // Check shortly after boot (without competing with initial hydration), then periodically while open.
  setTimeout(() => void checkForPwaUpdate(), 4000);
  setInterval(() => {
    if (document.visibilityState === "visible") void checkForPwaUpdate();
  }, PERIODIC_CHECK_MS);
}

/** Checks `/version.json` (bypassing all caches) and nudges the Service Worker to check for updates. */
export async function checkForPwaUpdate(opts: { force?: boolean } = {}): Promise<"available" | "up-to-date" | "error"> {
  if (typeof window === "undefined" || !navigator.onLine) return "error";
  if (inFlightCheck) return inFlightCheck;

  const now = Date.now();
  if (!opts.force && now - lastCheckedAt < CHECK_THROTTLE_MS) {
    return state.available ? "available" : "up-to-date";
  }
  lastCheckedAt = now;

  if (opts.force) setState({ checking: true });

  inFlightCheck = (async () => {
    try {
      if (swRegistration) {
        void swRegistration.update().catch(() => {});
      }

      const res = await fetch(`/version.json?t=${Date.now()}`, {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!res.ok) return "error";
      const data = (await res.json()) as { buildId?: unknown };
      const remote = typeof data.buildId === "string" && data.buildId.trim() ? data.buildId.trim() : null;
      if (!remote) return "error";

      if (APP_BUILD_ID !== "dev" && remote !== APP_BUILD_ID) {
        markAvailable(remote);
        return "available";
      }
      return state.available ? "available" : "up-to-date";
    } catch {
      return "error";
    } finally {
      if (opts.force) setState({ checking: false });
      inFlightCheck = null;
    }
  })();

  return inFlightCheck;
}

export function dismissPwaUpdate(): void {
  setState({ dismissed: true });
}

/** Activates any waiting Service Worker, clears stale app-shell caches, and reloads cleanly. */
export async function applyPwaUpdate(): Promise<void> {
  if (state.applying) return;
  setState({ applying: true });

  try {
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith("a1-shell-")).map((k) => caches.delete(k)));
    }
    if (swRegistration?.waiting) {
      const swChanged = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 400);
        navigator.serviceWorker.addEventListener(
          "controllerchange",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
      swRegistration.waiting.postMessage({ type: "SKIP_WAITING" });
      await swChanged;
    } else if (swRegistration) {
      await swRegistration.update().catch(() => {});
    }
  } catch {
    // Still reload even if cache/SW cleanup partially failed.
  }

  window.location.reload();
}

export function usePwaUpdate(): PwaUpdateState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );
}
