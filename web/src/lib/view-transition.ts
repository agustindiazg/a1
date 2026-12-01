import { flushSync } from "react-dom";
import type { ActiveView } from "./store";

export type NavTransitionKind = "push" | "pop" | "tab" | "none";

const ROOT_TABS = new Set<ActiveView>(["lists", "today", "search", "profile"]);

function isMobileViewport(): boolean {
  return typeof matchMedia === "function" && matchMedia("(max-width: 767px)").matches;
}

function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Classifies a view navigation into an iOS-native transition kind:
 * - "push": drilling deeper into a list, smart detail view, or Settings (slides in from right)
 * - "pop": returning back to Lists home or leaving Settings (top page slides off to right)
 * - "tab": switching peer bottom-bar tabs (fast, subtle crossfade)
 * - "none": same view/list or non-animated updates
 */
export function classifyNavTransition(
  fromView: ActiveView,
  fromListId: number | null,
  toView: ActiveView,
  toListId: number | null,
): NavTransitionKind {
  if (fromView === toView && (toView !== "list" || fromListId === toListId)) return "none";

  // Entering Settings from anywhere pushes cleanly; leaving Settings pops back.
  if (toView === "settings") return "push";
  if (fromView === "settings") return "pop";

  const fromRoot = ROOT_TABS.has(fromView);
  const toRoot = ROOT_TABS.has(toView);

  // Returning to Lists home from a detail page (list / upcoming / assigned / join) pops.
  if (!fromRoot && toView === "lists") return "pop";

  // Drilling from a root tab (Lists, Today, Search) into a detail page pushes.
  if (fromRoot && !toRoot) return "push";

  // Navigating from one detail view into a list (e.g. tapping a list badge inside Upcoming/Assigned) pushes.
  if (!fromRoot && toView === "list") return "push";

  // Switching peer root tabs (or jumping from a list directly to Today / Search via bottom dock) crossfades.
  if (toRoot) return "tab";

  return "tab";
}

type DocumentWithVT = Document & {
  startViewTransition?: (updateCallback: () => void) => {
    finished: Promise<void>;
  };
};

let seq = 0;
let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Runs a state mutation inside a GPU-composited page transition.
 * Mobile (< 768px) gets iOS-style push/pop slides; desktop gets a subtle directional
 * crossfade of the main pane only (sidebar and detail pane stay put).
 * With reduced motion enabled, executes synchronously with zero delay.
 */
export function runNavTransition(kind: NavTransitionKind, update: () => void): void {
  if (kind === "none" || typeof document === "undefined" || prefersReducedMotion()) {
    update();
    return;
  }

  const root = document.documentElement;
  const doc = document as DocumentWithVT;
  const navKind = isMobileViewport() ? kind : `desktop-${kind}`;

  if (typeof doc.startViewTransition === "function") {
    const id = ++seq;
    root.dataset.navTransition = navKind;
    try {
      const vt = doc.startViewTransition(() => {
        flushSync(update);
      });
      void vt.finished.finally(() => {
        if (seq === id) delete root.dataset.navTransition;
      });
    } catch {
      if (seq === id) delete root.dataset.navTransition;
      update();
    }
    return;
  }

  // Fallback for older mobile WebKit without View Transitions API: crisp entrance keyframe on .task-view.
  const id = ++seq;
  if (fallbackTimer !== null) clearTimeout(fallbackTimer);
  root.dataset.navFallback = navKind;
  update();
  fallbackTimer = setTimeout(() => {
    fallbackTimer = null;
    if (seq === id) delete root.dataset.navFallback;
  }, 340);
}
