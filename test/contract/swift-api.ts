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
 * Every "METHOD /api/route" the apps call: literal `"METHOD", "/api/…"` pairs, paths kept in a
 * variable first (`var path = "/api/users?q=…"`, then `send("GET", path)`), and any other /api
 * literal, which is a URL the apps load directly (a photo: `"/api/users/\(id)/avatar?v=…"`) — a GET.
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
    for (const m of source.matchAll(/var path = "\/api\/[^"]*"[\s\S]{0,400}?\b(?:send|request)\("(GET|POST|PATCH|PUT|DELETE)", path/g)) claim(m.index + "var path = ".length, m[1]);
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
