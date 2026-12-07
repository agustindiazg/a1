import { PROJECT_COLORS, type ProjectColor } from "./types.ts";

export const TAG_MAX_LENGTH = 64;
export const TAG_LIMIT = 100;
/** How many tags of one place (a project, or your private notes and links) can have a chosen color. */
export const TAG_COLOR_LIMIT = 500;
export type TagEntity = "projects" | "tasks" | "notes" | "links";
/** Tags use the project palette. */
export const TAG_COLORS = PROJECT_COLORS;
export type TagColor = ProjectColor;
/** Chosen colors of a place's tags, by `tagKey`. A tag without one gets `defaultTagColor`. */
export type TagColors = Partial<Record<string, TagColor>>;

export function cleanTag(value: string): string {
  return value.normalize("NFC").trim().replace(/\s+/g, " ");
}

export function tagKey(value: string): string {
  return cleanTag(value).toLowerCase();
}

export function uniqueTags(values: Iterable<string>): string[] {
  const labels = new Map<string, string>();
  for (const value of values) {
    const key = tagKey(value);
    if (!labels.has(key)) labels.set(key, value);
  }
  return [...labels.values()];
}

/**
 * The color a tag has until someone picks one: stable for its name (FNV-1a over the key's UTF-16 code
 * units), so the same tag looks the same everywhere. The Apple app computes the same (Tags.swift).
 */
export function defaultTagColor(key: string): TagColor {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return TAG_COLORS[hash % TAG_COLORS.length]!;
}

export function tagColor(label: string, colors: TagColors | undefined): TagColor {
  const key = tagKey(label);
  return colors?.[key] ?? defaultTagColor(key);
}

export function matchesTag(entity: { tags?: readonly string[] }, key: string | null): boolean {
  return key === null || Boolean(entity.tags?.some((label) => tagKey(label) === key));
}
