// localStorage, which can throw in private modes or with storage blocked.

/** Keys saved before lists were renamed to projects ("listId", "listSort:7", "smartAll:showList"). */
function legacyKey(key: string): string | null {
  const old = key.replace(/project/g, "list").replace(/Project/g, "List");
  return old === key ? null : old;
}

export function storageGet(key: string): string | null {
  try {
    const value = localStorage.getItem(key);
    if (value !== null) return value;
    const old = legacyKey(key);
    return old === null ? null : localStorage.getItem(old);
  } catch {
    return null;
  }
}

export function storageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
    const old = legacyKey(key);
    if (old !== null) localStorage.removeItem(old);
  } catch {
    // ignore
  }
}
