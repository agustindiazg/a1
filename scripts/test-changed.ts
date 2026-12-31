import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { matchesGlob, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// First matching rule wins. Keep the fallback broad for shared types, the router,
// schema, dependencies and files that have no known narrower test boundary.
const documentation = /^docs\/|\.md$/i;
const rules: [RegExp, string[]][] = [
  [/^design\//, []],
  [documentation, ["docs"]],
  [/^\.github\/(workflows\/(apple|browser|ci)\.yml|dependabot\.yml)$/, ["tooling"]],
  [/^test\/contract\//, ["api-contract"]],
  [/^test\/model\//, ["web-store-*"]],
  [/^test\/fixtures\/view-route\./, ["web-view-route"]],
  [/^ios\//, ["api-contract"]],
  [
    /^server\/validation\.ts$/,
    [
      "validation",
      "note*",
      "tags",
      "links",
      "decoders",
      "account",
      "task-update",
      "project-settings",
      "power-features",
      "mcp*",
      "api-contract",
    ],
  ],
  [
    /^server\/(tags|routes\/(links|notes|tags|views))\.ts$/,
    ["validation", "note*", "tags", "links", "views", "mcp*", "tokens", "agent-parity", "api-contract"],
  ],
  [/^server\/(routes\/(tokens|oauth)|tokens)\.ts$/, ["tokens", "scopes", "oauth", "mcp*", "account", "agent-parity"]],
  [
    /^server\/(projects|routes\/(projects|sharing))\.ts$/,
    ["project-*", "realtime", "scopes", "tokens", "lifecycle*", "mcp*", "agent-parity", "api-contract"],
  ],
  [
    /^server\/(tasks|task-(input|ops|schedule|service|writes)|routes\/(tasks|subtasks))\.ts$/,
    [
      "task-update",
      "client-op-keys",
      "power-features",
      "note-tasks",
      "tags",
      "realtime",
      "scopes",
      "tokens",
      "mcp*",
      "agent-parity",
      "api-contract",
    ],
  ],
  [/^server\/routes\/push\.ts$/, ["push", "power-features", "tokens", "agent-parity"]],
  [
    /^server\/(images|storage|routes\/images)\.ts$/,
    ["images", "tokens", "mcp*", "agent-parity", "lifecycle*", "api-contract"],
  ],
  [/^server\/(link-previews|page-image|public-fetch|storage|images)\.ts$/, ["link-previews", "links"]],
  [/^server\/mcp\.ts$/, ["mcp*", "agent-parity", "tokens", "scopes", "oauth"]],
  [/^server\/oauth\.ts$/, ["oauth", "tokens", "scopes", "mcp*"]],
  [/^server\/(app-env|uat)\.ts$/, ["app-env", "uat"]],
  [/^server\/push\.ts$/, ["push", "power-features"]],
  [
    /^(server\/notes|shared\/(note-lines|text-merge))\.ts$/,
    ["note*", "links", "mcp-*", "web-note-*", "text-merge", "api-contract"],
  ],
  [/^shared\/tags\.ts$/, ["tags", "mcp-tags", "links", "notes", "api-contract"]],
  [
    /^web\/src\/lib\/(store|store-entities|store-events|live-sync|api-paths|offline|outbox|temp-ids)\.ts$/,
    ["web-*", "client-op-keys", "realtime"],
  ],
  [/^web\/src\/lib\/note-/, ["web-note-*", "note*", "text-merge"]],
  [/^(web|e2e)\/|^playwright\.config\.ts$/, ["web-*", "app-env", "project-surfaces"]],
  [/^(deploy\/|Dockerfile$|\.dockerignore$|\.github\/workflows\/deploy)/, ["deploy", "tooling"]],
  [/^(scripts\/(dev\.ts|doctor\.mjs|test-changed\.ts)|vite\.config\.ts|\.nvmrc)$/, ["tooling", "dev", "deploy"]],
  [/^scripts\/lint\.ts$|^\.oxlintrc\.json$/, ["lint", "conventions"]],
];

export function selectTests(paths: string[], suite: string[]): string[] {
  const selected = new Set<string>();
  for (const path of paths) {
    if (suite.includes(path)) {
      selected.add(path);
      continue;
    }
    const patterns = rules.find(([match]) => match.test(path))?.[1];
    if (!patterns) return suite;
    for (const pattern of patterns) {
      const files = suite.filter((file) => matchesGlob(file, `test/${pattern}.test.ts`));
      if (!files.length) return suite;
      for (const file of files) selected.add(file);
    }
  }
  return suite.filter((file) => selected.has(file));
}

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 16 << 20 });
}

function defaultBase(): string {
  for (const ref of ["origin/main", "main"]) {
    if (spawnSync("git", ["rev-parse", "--verify", "--quiet", ref]).status === 0) return ref;
  }
  return "HEAD";
}

function changedFiles(base: string): string[] {
  const commit = git("rev-parse", "--verify", "--end-of-options", `${base}^{commit}`).trim();
  const start = git("merge-base", commit, "HEAD").trim();
  const diff = ["diff", "--no-renames", "--name-only", "-z"];
  const changes = [
    git(...diff, start, "HEAD", "--"),
    git(...diff, "--cached", "--"),
    git(...diff, "--"),
    git("ls-files", "--others", "--exclude-standard", "-z"),
  ];
  return [...new Set(changes.join("").split("\0").filter(Boolean))];
}

function parseArgs(args: string[]) {
  const list = args.includes("--list");
  const options = args.filter((arg) => arg !== "--list");
  if (options.length && (options.length !== 2 || options[0] !== "--base")) {
    throw new Error("Usage: npm run test:changed -- [--base <ref>] [--list]");
  }
  return { base: options[1] ?? defaultBase(), list };
}

function main(args: string[]): void {
  const { base, list } = parseArgs(args);
  const paths = changedFiles(base);
  const suite = readdirSync("test")
    .filter((f) => f.endsWith(".test.ts"))
    .map((f) => `test/${f}`);
  const tests = selectTests(paths, suite);
  console.log(
    `Changes since merge-base with ${base} including local edits: ${paths.length} paths, ${tests.length}/${suite.length} Node test files.`,
  );
  const code = paths.filter((path) => !documentation.test(path));
  if (code.some((path) => /^(web|e2e)\/|^(vite|playwright)\.config/.test(path)))
    console.log("Browser coverage is separate: npm run test:ui");
  if (code.some((path) => path.startsWith("ios/")))
    console.log("Apple coverage is separate: swift test --package-path ios/A1Kit");
  if (list) {
    for (const file of tests) console.log(file);
  } else if (tests.length) {
    const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "--test", ...tests], {
      stdio: "inherit",
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
