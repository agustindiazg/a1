export const TAG_MAX_LENGTH = 64;
export const TAG_LIMIT = 100;
export type TagEntity = "projects" | "tasks" | "notes" | "links";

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

export function matchesTag(entity: { tags?: readonly string[] }, key: string | null): boolean {
  return key === null || Boolean(entity.tags?.some((label) => tagKey(label) === key));
}
