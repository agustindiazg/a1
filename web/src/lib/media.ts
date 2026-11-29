import { useSyncExternalStore } from "react";

const mobileQuery = typeof matchMedia === "function" ? matchMedia("(max-width: 767px)") : null;

function subscribe(listener: () => void) {
  mobileQuery?.addEventListener("change", listener);
  return () => mobileQuery?.removeEventListener("change", listener);
}

function snapshot() {
  return mobileQuery?.matches ?? false;
}

/** Reactive match for phone viewports (< 768px). */
export function useIsMobile(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => false);
}
