// What a project's page shows: its views (everything, or one kind of thing) and how the mural arranges its cards.
import { compareBySort } from "./task-sort.ts";
import { defaultTagColor, TAG_COLORS, type TagColor } from "../../../shared/tags.ts";
import type { Task } from "../../../shared/types.ts";

/** The views, in the order they're offered. */
const PROJECT_VIEWS = ["all", "tasks", "images", "notes", "links"] as const;
export type ProjectViewName = (typeof PROJECT_VIEWS)[number];
export type ProjectKind = Exclude<ProjectViewName, "all">;

export function parseProjectView(value: string | null): ProjectViewName | null {
  return PROJECT_VIEWS.find((view) => view === value) ?? null;
}

/** The views a project offers: none to choose from until it holds two kinds of things. */
export function projectViews(kinds: ReadonlySet<ProjectKind>): ProjectViewName[] {
  return kinds.size < 2 ? [] : PROJECT_VIEWS.filter((view) => view === "all" || kinds.has(view));
}

/** The view to show: the one wanted while the project has something for it, else all of it, or the list if it's only tasks. */
export function shownView(wanted: ProjectViewName | null, kinds: ReadonlySet<ProjectKind>): ProjectViewName {
  const onlyTasks = kinds.size === 1 && kinds.has("tasks");
  if (onlyTasks) return "tasks";
  return wanted !== null && (wanted === "all" || kinds.has(wanted)) ? wanted : "all";
}

/** What to do next: by date, and then in the list's own order. */
export function nextTasks(open: readonly Task[], limit: number): Task[] {
  return open.toSorted(compareBySort("due", (a, b) => b.position - a.position || b.createdAt - a.createdAt)).slice(0, limit);
}

const PAPERS = TAG_COLORS.filter((color) => color !== "gray");

/** A note's paper: always the same one for a note, and different for the ones created next to it. */
export function noteColor(id: number): TagColor {
  return PAPERS[Math.abs(id) % PAPERS.length] ?? "yellow";
}

/** The site a link goes to, as people say it. */
export function siteOf(url: string): string {
  return new URL(url).hostname.replace(/^www\./, "");
}

/** A site's tile: the same color for all its links. */
export function siteColor(site: string): TagColor {
  const color = defaultTagColor(site);
  return color === "gray" ? "blue" : color;
}

export function muralColumns(width: number): number {
  return width < 520 ? 2 : width < 820 ? 3 : 4;
}

type MuralBox = { span: number; height: number };

/** Places each card, in order, where it ends up highest. */
export function muralLayout<Box extends MuralBox>(boxes: readonly Box[], columns: number, gap: number): { placed: (Box & { column: number; top: number })[]; height: number } {
  const ends = Array.from({ length: columns }, () => 0);
  const placed = boxes.map((box) => {
    const width = Math.min(box.span, columns);
    let place = { column: 0, top: Infinity };
    for (let column = 0; column + width <= columns; column++) {
      const top = Math.max(...ends.slice(column, column + width));
      if (top < place.top) place = { column, top };
    }
    ends.fill(place.top + box.height + gap, place.column, place.column + width);
    return { ...box, span: width, ...place };
  });
  return { placed, height: Math.max(0, Math.max(...ends) - gap) };
}
