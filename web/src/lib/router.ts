// Lightweight URL sync for /projects/:id, /views/:id, /notes[/:id], /today, /upcoming, /all, /assigned, /settings[/:section] and /join/:token.

export const SETTINGS_SECTIONS = [
  "profile",
  "account",
  "devices",
  "notifications",
  "ai",
  "tokens",
  "preferences",
  "help",
  "danger",
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export type RouteTarget =
  | { kind: "projects" }
  | { kind: "project"; projectId: number }
  | { kind: "custom-view"; viewId: number }
  | { kind: "today" }
  | { kind: "upcoming" }
  | { kind: "all" }
  | { kind: "assigned" }
  | { kind: "search" }
  | { kind: "notes" }
  | { kind: "links" }
  | { kind: "images" }
  | { kind: "note"; noteId: number }
  | { kind: "admin" }
  | { kind: "profile" }
  | { kind: "settings"; section: SettingsSection | null }
  | { kind: "join"; token: string }
  | { kind: "oauth-authorize" }
  | { kind: "default" };

const PROJECT_PATH = /^\/projects\/(\d+)\/?$/;
const NOTE_PATH = /^\/notes\/(\d+)\/?$/;
const VIEW_PATH = /^\/views\/(\d+)\/?$/;
const JOIN_PATH = /^\/join\/([a-zA-Z0-9_-]+)\/?$/;
const SETTINGS_PATH = /^\/settings(?:\/([a-z]+))?\/?$/;

function isSection(value: string | undefined): value is SettingsSection {
  return (SETTINGS_SECTIONS as readonly string[]).includes(value ?? "");
}

export function parseRoute(pathname = location.pathname): RouteTarget {
  if (pathname === "/oauth/authorize" || pathname === "/oauth/authorize/") return { kind: "oauth-authorize" };
  if (pathname === "/projects" || pathname === "/projects/") return { kind: "projects" };
  if (pathname === "/today" || pathname === "/today/") return { kind: "today" };
  if (pathname === "/upcoming" || pathname === "/upcoming/") return { kind: "upcoming" };
  if (pathname === "/all" || pathname === "/all/") return { kind: "all" };
  if (pathname === "/assigned" || pathname === "/assigned/") return { kind: "assigned" };
  if (pathname === "/search" || pathname === "/search/") return { kind: "search" };
  if (pathname === "/admin" || pathname === "/admin/") return { kind: "admin" };
  if (pathname === "/profile" || pathname === "/profile/") return { kind: "profile" };
  if (pathname === "/notes" || pathname === "/notes/") return { kind: "notes" };
  if (pathname === "/links" || pathname === "/links/") return { kind: "links" };
  if (pathname === "/images" || pathname === "/images/") return { kind: "images" };
  const viewMatch = VIEW_PATH.exec(pathname);
  if (viewMatch) return { kind: "custom-view", viewId: Number(viewMatch[1]) };
  const noteMatch = NOTE_PATH.exec(pathname);
  if (noteMatch) return { kind: "note", noteId: Number(noteMatch[1]) };
  const settingsMatch = SETTINGS_PATH.exec(pathname);
  if (settingsMatch) return { kind: "settings", section: isSection(settingsMatch[1]) ? settingsMatch[1] : null };
  const joinMatch = JOIN_PATH.exec(pathname);
  if (joinMatch) return { kind: "join", token: joinMatch[1]! };
  const projectMatch = PROJECT_PATH.exec(pathname);
  if (projectMatch) return { kind: "project", projectId: Number(projectMatch[1]) };
  return { kind: "default" };
}

export function routeToPath(target: RouteTarget): string {
  switch (target.kind) {
    case "projects":
      return "/projects";
    case "project":
      return `/projects/${target.projectId}`;
    case "custom-view":
      return `/views/${target.viewId}`;
    case "today":
      return "/today";
    case "upcoming":
      return "/upcoming";
    case "all":
      return "/all";
    case "assigned":
      return "/assigned";
    case "search":
      return "/search";
    case "links":
      return "/links";
    case "images":
      return "/images";
    case "notes":
      return "/notes";
    case "note":
      return `/notes/${target.noteId}`;
    case "admin":
      return "/admin";
    case "profile":
      return "/profile";
    case "settings":
      return target.section ? `/settings/${target.section}` : "/settings";
    case "join":
      return `/join/${target.token}`;
    case "oauth-authorize":
      return "/oauth/authorize";
    case "default":
      return "/";
  }
}

export function syncRouteUrl(target: RouteTarget, { replace = false } = {}): void {
  if (target.kind === "oauth-authorize") return; // preserve query string (?client_id=...)
  const path = routeToPath(target);
  if (location.pathname === path) return;
  try {
    if (replace) history.replaceState(null, "", path);
    else history.pushState(null, "", path);
  } catch {
    // ignore in restricted environments
  }
}

const PENDING_INVITE_KEY = "a1:pendingInviteToken";

export function getPendingInvite(): string | null {
  try {
    return sessionStorage.getItem(PENDING_INVITE_KEY);
  } catch {
    return null;
  }
}

export function setPendingInvite(token: string | null): void {
  try {
    if (token) sessionStorage.setItem(PENDING_INVITE_KEY, token);
    else sessionStorage.removeItem(PENDING_INVITE_KEY);
  } catch {
    // ignore
  }
}
