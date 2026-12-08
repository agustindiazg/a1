// What the iOS/macOS apps (ios/, Swift) ask of the server, read straight from their sources: every
// "METHOD", "/api/..." request they make and every live event name they decode. The contract test
// holds the server to exactly this list, so a new call in Swift needs a contract entry.
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

const ROOT = new URL("../../", import.meta.url).pathname;
const METHODS = "GET|POST|PATCH|PUT|DELETE";

async function swiftSources(): Promise<string[]> {
  const files = (await readdir(join(ROOT, "ios"), { recursive: true })).filter((f) => f.endsWith(".swift") && !f.includes("Tests/") && !f.includes("UITests"));
  return Promise.all(files.sort().map((f) => readFile(join(ROOT, "ios", f), "utf8")));
}

/** "/api/tasks/\(id)/restore?x=\(y)" → "/api/tasks/:id/restore" (interpolations become params; no query). */
export function routeOf(swiftPath: string): string {
  return swiftPath
    .replace(/\?.*$/, "")
    .replace(/\\\((?:[^()]|\([^()]*\))*\)/g, ":id")
    .replace(/(?::id)+/g, ":id"); // "\(id)\(suffix)" (a query built separately) is still one param
}

/** The "/api/…" string literals of one source, by offset. */
function apiLiterals(source: string): Map<number, string> {
  return new Map([...source.matchAll(/"(\/api\/[^"]*)"/g)].map((m) => [m.index, m[1] ?? ""]));
}

/**
 * Every "METHOD /api/route" the apps call: literal `"METHOD", "/api/…"` pairs, any /api literal on the
 * line of a `send("METHOD", …)` call, paths kept in a variable first (`var path = "/api/users?q=…"` or
 * `let path = id.map { … } ?? "/api/…"`, then `send("GET", path)`), a computed `var path: String`
 * sent as `send("PATCH", target.path)`, and any other /api literal, which is a URL the apps load
 * directly (a photo: `"/api/users/\(id)/avatar?v=…"`) — a GET.
 */
export async function swiftEndpoints(): Promise<string[]> {
  const found = new Set<string>();
  for (const source of await swiftSources()) {
    const literals = apiLiterals(source);
    const claim = (offset: number, method: string | undefined) => {
      const path = literals.get(offset);
      if (path === undefined || method === undefined) return;
      found.add(`${method} ${routeOf(path)}`);
      literals.delete(offset);
    };
    for (const m of source.matchAll(new RegExp(`"(${METHODS})",(\\s*)"/api/`, "g"))) claim(m.index + (m[1] ?? "").length + 3 + (m[2] ?? "").length, m[1]);
    const claimIn = (start: number, end: number, method: string | undefined) => {
      for (const offset of literals.keys()) if (offset >= start && offset < end) claim(offset, method);
    };
    // `send("GET", projectId.map { "/api/a?projectId=\($0)" } ?? "/api/a")`: every literal in the call's line.
    for (const m of source.matchAll(new RegExp(`\\b(?:send|request)\\("(${METHODS})",[^\\n]*`, "g"))) claimIn(m.index, m.index + m[0].length, m[1]);
    // `let path = projectId.map { "/api/a/\($0)" } ?? "/api/b"`, then `send("PATCH", path)`.
    for (const m of source.matchAll(/(?:var|let) path = [^\n]*"\/api\/[^\n]*[\s\S]{0,400}?\b(?:send|request)\("(GET|POST|PATCH|PUT|DELETE)", path\b/g)) {
      claimIn(m.index, m.index + m[0].indexOf("\n"), m[1]);
    }
    // A computed `var path: String { switch self { case …: "/api/…" } }` sent as `send("PATCH", target.path, …)`.
    const sentPaths = new Set([...source.matchAll(new RegExp(`\\b(?:send|request)\\("(${METHODS})", \\w+\\.path\\b`, "g"))].map((m) => m[1]));
    const [pathMethod] = sentPaths;
    if (sentPaths.size === 1) {
      for (const m of source.matchAll(/var path: String \{[\s\S]*?\n {2}\}/g)) claimIn(m.index, m.index + m[0].length, pathMethod);
    }
    for (const path of literals.values()) found.add(`GET ${routeOf(path)}`);
  }
  return [...found].sort();
}

/** Every live event name the apps decode (ServerEvent.decode). */
export async function swiftEvents(): Promise<string[]> {
  const found = new Set<string>();
  for (const source of await swiftSources()) {
    const decode = /static func decode\(name: String[\s\S]*?default:/.exec(source)?.[0] ?? "";
    for (const m of decode.matchAll(/case "([a-z-]+)":/g)) found.add(m[1] ?? "");
  }
  return [...found].sort();
}
