// Which screen the app shows, and how it maps to and from the URL. Pure: no store, no DOM.
import type { RouteTarget, SettingsSection } from "./router";
import type { StartView } from "../../../shared/types.ts";

export type ActiveView =
  | "projects"
  | "project"
  | "custom-view"
  | "today"
  | "upcoming"
  | "all"
  | "assigned"
  | "search"
  | "notes"
  | "links"
  | "images"
  | "note"
  | "admin"
  | "profile"
  | "settings"
  | "join"
  | "oauth-authorize";

/** The parts of the store that decide the URL. */
export type ViewLocation = {
  view: ActiveView;
  currentNoteId: number | null;
  currentCustomViewId: number | null;
  currentProjectId: number | null;
  joinToken: string | null;
  settingsSection: SettingsSection | null;
};

const PROJECT_OR_DEFAULT = (s: ViewLocation): RouteTarget =>
  s.currentProjectId !== null ? { kind: "project", projectId: s.currentProjectId } : { kind: "default" };

/** Each view's URL; one that's missing its id (or token) falls back to the current project. */
const TARGETS: { [V in ActiveView]: (s: ViewLocation) => RouteTarget } = {
  projects: () => ({ kind: "projects" }),
  today: () => ({ kind: "today" }),
  upcoming: () => ({ kind: "upcoming" }),
  all: () => ({ kind: "all" }),
  assigned: () => ({ kind: "assigned" }),
  search: () => ({ kind: "search" }),
  notes: () => ({ kind: "notes" }),
  links: () => ({ kind: "links" }),
  images: () => ({ kind: "images" }),
  admin: () => ({ kind: "admin" }),
  profile: () => ({ kind: "profile" }),
  "oauth-authorize": () => ({ kind: "oauth-authorize" }),
  settings: (s) => ({ kind: "settings", section: s.settingsSection }),
  note: (s) => (s.currentNoteId !== null ? { kind: "note", noteId: s.currentNoteId } : PROJECT_OR_DEFAULT(s)),
  "custom-view": (s) => (s.currentCustomViewId !== null ? { kind: "custom-view", viewId: s.currentCustomViewId } : PROJECT_OR_DEFAULT(s)),
  join: (s) => (s.joinToken ? { kind: "join", token: s.joinToken } : PROJECT_OR_DEFAULT(s)),
  project: PROJECT_OR_DEFAULT,
};

/** The URL for what's on screen. */
export function routeTargetOf(s: ViewLocation): RouteTarget {
  return TARGETS[s.view](s);
}

/** Views a fresh snapshot leaves alone when the URL doesn't name a screen. */
const KEPT_ON_SNAPSHOT: ReadonlySet<ActiveView> = new Set([
  "projects", "today", "upcoming", "all", "assigned", "search", "notes", "note", "custom-view", "settings",
]);

export type SnapshotViewInput = {
  /** The user's start view, when this snapshot should apply it. */
  startView: StartView | null;
  /** The server said "last" after a cached snapshot had jumped elsewhere. */
  undoCachedStart: boolean;
  superAdmin: boolean;
  /** Where to land with nothing else to go on ("projects" on phones). */
  fallback: ActiveView;
};

type SnapshotRouteKind = Exclude<RouteTarget["kind"], "oauth-authorize">;

/** The view a URL names on a snapshot, or null when it doesn't name one (keep the current view). */
const ROUTE_VIEWS: { [K in SnapshotRouteKind]: (o: SnapshotViewInput) => ActiveView | null } = {
  join: () => "join",
  settings: () => "settings",
  note: () => "note",
  "custom-view": () => "custom-view",
  links: () => "links",
  images: () => "images",
  admin: (o) => (o.superAdmin ? "admin" : "profile"),
  projects: () => null,
  project: () => null,
  today: () => null,
  upcoming: () => null,
  all: () => null,
  assigned: () => null,
  search: () => null,
  notes: () => null,
  profile: () => null,
  default: () => null,
};

/** The view after a snapshot: the OAuth screen, then the start view, then the URL, then the current view. */
export function snapshotView(route: RouteTarget, current: ActiveView, o: SnapshotViewInput): ActiveView {
  if (route.kind === "oauth-authorize") return "oauth-authorize";
  if (o.startView && o.startView !== "last") return o.startView;
  if (o.undoCachedStart) return o.fallback;
  return ROUTE_VIEWS[route.kind](o) ?? (KEPT_ON_SNAPSHOT.has(current) ? current : o.fallback);
}

/** What a signed-out visitor sees: the landing page, the sign-in or sign-up form, or a password reset step. */
export type SignedOutScreenKind = "landing" | "login" | "signup" | "forgot" | "reset";

/**
 * The landing page shows only in a browser tab at "/". The installed app and invite links go
 * straight to the form, and so does every other path (a signed-out deep link signs in first).
 */
export function signedOutScreenFor(pathname: string, standalone: boolean, hasInvite: boolean): SignedOutScreenKind {
  if (pathname === "/signup" || pathname === "/signup/") return "signup";
  // Asking for a reset link, and the page the emailed link opens.
  if (pathname === "/forgot-password") return "forgot";
  if (pathname === "/reset-password") return "reset";
  if (pathname === "/" && !standalone && !hasInvite) return "landing";
  return "login";
}
