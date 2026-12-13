import { tagKey, TAG_LIMIT, uniqueTags } from "../shared/tags.ts";
import { db } from "./db.ts";
import { HttpError } from "./http.ts";
import { parseTags } from "./validation.ts";

export function storedTags(raw: string): string[] {
  if (raw === "[]") return [];
  const tags: unknown = JSON.parse(raw);
  if (!Array.isArray(tags) || !tags.every((tag: unknown) => typeof tag === "string"))
    throw new Error("Invalid stored tags");
  return tags;
}

export const setEntityTags = {
  tasks: db.prepare("UPDATE tasks SET tags = ? WHERE id = ?"),
  notes: db.prepare("UPDATE notes SET tags = ? WHERE id = ?"),
  links: db.prepare("UPDATE links SET tags = ? WHERE id = ?"),
};

/** The stored tags with these added and removed, or null when nothing changes. */
export function retag(raw: string, change: { add: string[]; remove: ReadonlySet<string> }): string[] | null {
  const tags = uniqueTags([...storedTags(raw).filter((tag) => !change.remove.has(tagKey(tag))), ...change.add]);
  if (tags.length > TAG_LIMIT) throw new HttpError(400, `At most ${TAG_LIMIT} tags`);
  return JSON.stringify(tags) === raw ? null : tags;
}

/** Parses an { add, remove } pair of tag lists (either may be missing). */
export function parseTagChange(change: { add?: unknown; remove?: unknown }): {
  add: string[];
  remove: ReadonlySet<string>;
} {
  return {
    add: change.add === undefined ? [] : parseTags(change.add),
    remove: new Set((change.remove === undefined ? [] : parseTags(change.remove)).map(tagKey)),
  };
}
