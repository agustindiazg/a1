import { useSyncExternalStore } from "react";

const mobileQuery = typeof matchMedia === "function" ? matchMedia("(max-width: 767px)") : null;
const wideQuery = typeof matchMedia === "function" ? matchMedia("(min-width: 1024px)") : null;

function subscribeMobile(listener: () => void) {
  mobileQuery?.addEventListener("change", listener);
  return () => mobileQuery?.removeEventListener("change", listener);
}

function snapshotMobile() {
  return mobileQuery?.matches ?? false;
}

function subscribeWide(listener: () => void) {
  wideQuery?.addEventListener("change", listener);
  return () => wideQuery?.removeEventListener("change", listener);
}

function snapshotWide() {
  return wideQuery?.matches ?? true;
}

/** Reactive match for phone viewports (< 768px). */
export function useIsMobile(): boolean {
  return useSyncExternalStore(subscribeMobile, snapshotMobile, () => false);
}

/** Android's compact web presentation uses the same platform marker as the stylesheet. */
export function useIsAndroidMobile(): boolean {
  const mobile = useIsMobile();
  return mobile && typeof document !== "undefined" && document.documentElement.dataset["mobilePlatform"] === "android";
}

/** Reactive match for wide desktop viewports (>= 1024px) where 3 panes fit comfortably. */
export function useIsWideDesktop(): boolean {
  return useSyncExternalStore(subscribeWide, snapshotWide, () => true);
}

/** True when there is enough horizontal space to dock the Task Detail Inspector side-by-side. */
export function useCanSplitDetail(sidebarCollapsed: boolean): boolean {
  const isMobile = useIsMobile();
  const isWide = useIsWideDesktop();
  return !isMobile && (isWide || sidebarCollapsed);
}
