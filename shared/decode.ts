// Type guards for untrusted values (request bodies, stored JSON, DB text columns): narrow, don't cast.

/** A plain JSON object (not null, not an array). */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `value` is one of the listed literals; narrows to that union (e.g. isOneOf(PROJECT_COLORS, v)). */
export function isOneOf<const T extends readonly unknown[]>(values: T, value: unknown): value is T[number] {
  return values.includes(value);
}
