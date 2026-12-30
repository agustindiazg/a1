import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, matchesGlob, resolve } from "node:path";
import { isSeq, parseDocument } from "yaml";
import { selectTests } from "../scripts/test-changed.ts";

const suite = readdirSync("test")
  .filter((f) => f.endsWith(".test.ts"))
  .map((f) => `test/${f}`);

test("changed tests cover related areas, deduplicate and default to the full suite", () => {
  assert.deepEqual(selectTests([], suite), []);
  assert.deepEqual(selectTests(["AGENTS.md", "docs/image.svg", "ios/README.md"], suite), ["test/docs.test.ts"]);
  assert.deepEqual(selectTests(["design/research.md"], suite), []);
  const selected = selectTests(["server/notes.ts", "test/notes.test.ts", "ios/A1Kit/Models.swift"], suite);
  assert.ok(selected.includes("test/web-note-sync.test.ts"));
  assert.ok(selected.includes("test/mcp-notes.test.ts"));
  assert.ok(selected.includes("test/api-contract.test.ts"));
  assert.equal(selected.filter((file) => file === "test/notes.test.ts").length, 1);
  assert.ok(selected.length < suite.length);
  for (const domain of ["images", "links", "notes", "tags", "views", "tokens", "oauth", "push"]) {
    const focused = selectTests([`server/routes/${domain}.ts`], suite);
    assert.ok(focused.length < suite.length);
    for (const name of [domain, "tokens", "agent-parity"]) assert.ok(focused.includes(`test/${name}.test.ts`));
  }
  for (const domain of ["projects", "sharing", "tasks", "subtasks"]) {
    const focused = selectTests([`server/routes/${domain}.ts`], suite);
    const related = domain.endsWith("tasks") ? "client-op-keys" : "project-settings";
    assert.ok(focused.length < suite.length);
    for (const name of [related, "tokens", "realtime", "agent-parity"])
      assert.ok(focused.includes(`test/${name}.test.ts`));
  }
  for (const module of ["task-input", "task-writes", "task-schedule", "task-service", "projects", "tags"]) {
    const focused = selectTests([`server/${module}.ts`], suite);
    assert.ok(focused.length < suite.length);
    assert.ok(focused.includes("test/mcp-http.test.ts"));
  }
  for (const path of [
    "server/permissions.ts",
    "server/db.ts",
    "server/index.ts",
    "shared/types.ts",
    "package-lock.json",
    "test/removed.test.ts",
  ]) {
    assert.deepEqual(selectTests([path], suite), suite);
  }
});

function checkout(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "a1-tools-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { cwd },
    );
  git("init", "-q", "-b", "main");
  return { cwd, git };
}

test("test:changed includes branch, index, unstaged, renamed and new files, and propagates failures", (t) => {
  const { cwd, git } = checkout(t);
  const file = (id: string) => join(cwd, "test", `${id}.test.ts`);
  mkdirSync(join(cwd, "test"));
  for (const id of ["branch", "index", "local", "untouched"]) writeFileSync(file(id), "");
  git("add", "test");
  git("commit", "-qm", "base");
  git("switch", "-qc", "feature");
  writeFileSync(file("branch"), "// committed");
  git("commit", "-qam", "branch change");
  writeFileSync(file("index"), "// staged");
  git("add", "test");
  writeFileSync(file("local"), "// unstaged");
  writeFileSync(file("new file"), "throw Error('failing test')");
  // Node skips a nested --test invocation if it inherits the parent test runner's marker.
  const env = { ...process.env };
  delete env["NODE_TEST_CONTEXT"];
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [resolve("scripts/test-changed.ts"), ...args], { cwd, env, encoding: "utf8" });
  const list = run("--list");
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /4\/5 Node test files/);
  assert.doesNotMatch(list.stdout, /untouched/);
  assert.match(run("--base", "HEAD", "--list").stdout, /3\/5 Node test files/);
  const failed = run();
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /failing test/);
  renameSync(file("untouched"), file("renamed"));
  assert.match(run("--list").stdout, /5\/5 Node test files/);
  assert.notEqual(run("--base", "unknown-ref").status, 0);
});

test("doctor can diagnose a fresh checkout without installing or creating data", (t) => {
  const { cwd } = checkout(t);
  for (const file of [".nvmrc", "package.json", "scripts/doctor.mjs"])
    copyFileSync(file, join(cwd, file.split("/").at(-1) ?? file));
  const run = spawnSync(process.execPath, ["doctor.mjs"], { cwd, encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /FAIL +npm dependencies.*npm ci/);
  assert.ok(!readdirSync(cwd).includes("data"));
});

function config(path: string) {
  const doc = parseDocument(readFileSync(`.github/${path}.yml`, "utf8"));
  assert.deepEqual(doc.errors, [], path);
  return doc;
}

function patternsFor(name: string, trigger: string, key: string): string[] {
  const patterns = config(`workflows/${name}`).getIn(["on", trigger, key]);
  assert.ok(isSeq(patterns));
  return patterns.items.map(String);
}

test("deploy workflows skip documentation pushes, keep mixed pushes and manual runs", () => {
  for (const name of ["deploy", "deploy-dev"]) {
    const patterns = patternsFor(name, "push", "paths-ignore");
    const triggers = (...paths: string[]) =>
      paths.some((path) => !patterns.some((pattern) => matchesGlob(path, pattern)));
    assert.equal(triggers("AGENTS.md", "README.md", "docs/images/shot.png", "deploy/README.md"), false);
    assert.equal(triggers("docs/guide.md", "server/index.ts"), true);
    assert.equal(triggers("ios/A1/Sources/A1App.swift"), name === "deploy-dev");
    assert.ok(config(`workflows/${name}`).hasIn(["on", "workflow_dispatch"]));
  }
});

test("client PR checks cover shared changes and skip unrelated clients and guides", () => {
  for (const name of ["browser", "apple"]) {
    const patterns = patternsFor(name, "pull_request", "paths");
    function includes(file: string) {
      let included = false;
      for (const pattern of patterns) {
        if (matchesGlob(file, pattern.replace(/^!/, ""))) included = !pattern.startsWith("!");
      }
      return included;
    }
    assert.ok(includes("shared/types.ts") && includes("server/index.ts"));
    assert.equal(includes("ios/A1Kit/Package.swift"), name === "apple");
    assert.equal(includes("web/src/App.tsx"), name === "browser");
    assert.equal(includes("ios/README.md"), false);
    assert.equal(includes("docs/development.md"), false);
    assert.ok(includes(`.github/workflows/${name}.yml`));
  }
});

test("Dependabot schedules weekly updates for npm and GitHub Actions", () => {
  const configFile = config("dependabot");
  const ecosystems = [0, 1].map((index) => {
    assert.equal(configFile.getIn(["updates", index, "schedule", "interval"]), "weekly");
    return configFile.getIn(["updates", index, "package-ecosystem"]);
  });
  assert.deepEqual(new Set(ecosystems), new Set(["npm", "github-actions"]));
});
