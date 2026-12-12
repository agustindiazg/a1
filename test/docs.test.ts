import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { test } from "node:test";
import { parser } from "@lezer/markdown";
import GithubSlugger from "github-slugger";

type Guide = { headings: Set<string>; links: string[]; scripts: string[] };

function guide(text: string): Guide {
  const slugger = new GithubSlugger();
  const headings = new Set<string>();
  const links: string[] = [];
  // Markdown parsing prevents code samples that show link syntax from becoming link checks.
  parser.parse(text).iterate({
    enter({ name, from, to }) {
      const content = text.slice(from, to);
      if (name === "URL") links.push(content.replace(/^<|>$/g, ""));
      if (/^(ATX|Setext)Heading/.test(name)) {
        const title = content.split("\n")[0] ?? "";
        headings.add(slugger.slug(title.replace(/^#+\s*|\s+#+$/g, "").trim()));
      }
      if (name === "HTMLTag" || name === "HTMLBlock") {
        for (const m of content.matchAll(/\b(?:href|src)=["']([^"']+)["']/g)) if (m[1]) links.push(m[1]);
      }
    },
  });
  // Inspect script names only, never run commands copied from a document.
  const scripts: string[] = [];
  for (const m of text.matchAll(/\bnpm[ \t]+(?:run(?:-script)?[ \t]+([\w.:-]+)|(start|test)\b)/g)) {
    const script = m[1] ?? m[2];
    if (script) scripts.push(script);
  }
  return { headings, links, scripts };
}

function targetPath(source: string, path: string): string {
  const relative = decodeURIComponent(path.split("?")[0] ?? "");
  if (!relative) return source;
  const folder = relative.startsWith("/") ? "." : posix.dirname(source);
  return posix.join(folder, relative).replace(/\/$/, "");
}

function validLink(source: string, link: string, files: Set<string>, guides: Map<string, Guide>): boolean {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(link)) return true;
  const [path, fragment] = link.split("#");
  try {
    const target = targetPath(source, path ?? "");
    if (!files.has(target)) return false;
    if (!fragment || !target.endsWith(".md")) return true;
    return guides.get(target)?.headings.has(decodeURIComponent(fragment)) ?? false;
  } catch {
    return false;
  }
}

function problems(files: Set<string>, guides: Map<string, Guide>, scripts: Set<string>): string[] {
  const errors: string[] = [];
  for (const [source, doc] of guides) {
    for (const link of doc.links) {
      if (!validLink(source, link, files, guides)) errors.push(`${source} → ${link}`);
    }
    for (const script of doc.scripts) {
      if (!scripts.has(script)) errors.push(`${source} → unknown npm script ${script}`);
    }
  }
  return errors;
}

test("guides link to existing files, headings and npm scripts", () => {
  const names = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
    encoding: "utf8",
  });
  const files = new Set<string>(["."]);
  const guides = new Map<string, Guide>();
  for (const file of names.split("\0")) {
    if (!file || !existsSync(file)) continue;
    files.add(file);
    for (let dir = posix.dirname(file); dir !== "."; dir = posix.dirname(dir)) files.add(dir);
    if (file.endsWith(".md") && !file.startsWith("design/")) guides.set(file, guide(readFileSync(file, "utf8")));
  }
  const pkg: { scripts: Record<string, string> } = JSON.parse(readFileSync("package.json", "utf8"));
  assert.ok(guides.has("README.md") && guides.has("AGENTS.md"));
  assert.deepEqual(problems(files, guides, new Set(Object.keys(pkg.scripts))), []);
});

test("documentation checks resolve relative links, catch typos and leave examples and remote URLs alone", () => {
  const guides = new Map([
    [
      "docs/help.md",
      guide(
        [
          "[valid](../README.md#setup-1) [remote](https://example.org) [missing](bad.md)",
          "![icon](../icon%20a.svg) [wrong](#missing) `[sample](example.md)`",
          "```sh",
          "npm run test:ui && npm run typo",
          "```",
        ].join("\n"),
      ),
    ],
    ["README.md", guide("# Setup\n\n## Setup\n")],
  ]);
  const files = new Set([...guides.keys(), "icon a.svg"]);
  assert.deepEqual(problems(files, guides, new Set(["test:ui"])), [
    "docs/help.md → bad.md",
    "docs/help.md → #missing",
    "docs/help.md → unknown npm script typo",
  ]);
});
