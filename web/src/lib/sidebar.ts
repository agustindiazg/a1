// Whether the desktop sidebar is collapsed. Device-local, remembered in localStorage.
// (On phones the sidebar is a drawer instead, so this only affects md+ screens.)

import { useSyncExternalStore } from "react";
import { storageGet, storageSet } from "./storage";

const KEY = "sidebarCollapsed";
let collapsed = storageGet(KEY) === "1";
const listeners = new Set<() => void>();

export function setSidebarCollapsed(next: boolean): void {
  if (next === collapsed) return;
  collapsed = next;
  storageSet(KEY, next ? "1" : "0");
  for (const l of listeners) l();
}

export function toggleSidebar(): void {
  setSidebarCollapsed(!collapsed);
}

/**
 * Toggle, keeping keyboard focus somewhere sensible: when focus is on a toggle button or inside
 * the sidebar being hidden, it moves to the other toggle (they swap places as the sidebar opens).
 */
export function toggleSidebarKeepingFocus(): void {
  const active = document.activeElement;
  const next = !collapsed;
  const move = active instanceof HTMLElement && (active.closest("[data-sidebar]") || active.hasAttribute("data-sidebar-toggle"));
  setSidebarCollapsed(next);
  if (move) {
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-sidebar-toggle="${next ? "expand" : "collapse"}"]`)?.focus(),
    );
  }
}

export function useSidebarCollapsed(): boolean {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => collapsed,
  );
}

/** ⌘B / Ctrl+B, the usual shortcut for toggling a sidebar. */
export const SIDEBAR_SHORTCUT = "mod+b";
