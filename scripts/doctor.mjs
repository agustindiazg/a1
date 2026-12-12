// Keep this dependency-free and runnable before npm ci or a Node upgrade.
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync } from "node:fs";

function report(ok, label, fix, required = true) {
  const severity = required ? "FAIL" : "WARN";
  console.log(ok ? `OK    ${label}` : `${severity}  ${label} — ${fix}`);
  if (!ok && required) process.exitCode = 1;
}

function works(command, ...args) {
  return spawnSync(command, args, { stdio: "ignore", timeout: 15000 }).status === 0;
}

function writable() {
  try {
    accessSync(existsSync("data") ? "data" : ".", constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

async function hasChromium() {
  try {
    const { chromium } = await import("@playwright/test");
    const browser = await chromium.launch({ headless: true, timeout: 10000 });
    await browser.close();
    return true;
  } catch {
    return false;
  }
}

const ci = readFileSync(".nvmrc", "utf8").trim();
const [major, minor] = process.versions.node.split(".").map(Number);
const supported = major > 22 || (major === 22 && minor >= 18);
report(
  supported && process.features.typescript,
  `Node ${process.version} with TypeScript support (CI ${ci})`,
  "use nvm install && nvm use",
);
report(
  works(
    process.execPath,
    "-e",
    "new (require('node:sqlite').DatabaseSync)(':memory:').exec('CREATE VIRTUAL TABLE notes USING fts5(body)')",
  ),
  "SQLite with FTS5",
  `use Node ${ci} with built-in SQLite`,
);
report(works("git", "rev-parse", "--show-toplevel"), "Git checkout", "run inside the A1 checkout");
report(writable(), "Writable local data directory", "check directory permissions or use DATABASE_PATH=:memory:", false);

const installed = works("npm", "ls", "--depth=0", "--include=dev");
report(installed, "npm dependencies", "run npm ci (npm ls --depth=0 for details)");
if (installed)
  report(await hasChromium(), "Playwright Chromium", "run npx playwright install chromium for browser tests", false);
if (process.platform === "darwin") {
  report(works("xcodebuild", "-version"), "Xcode", "select Xcode with DEVELOPER_DIR for Apple builds", false);
  report(works("xcodegen", "--version"), "XcodeGen", "brew install xcodegen for Apple builds", false);
}
