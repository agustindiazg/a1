// Browser UI tests (`npm run test:ui`). By default they build the app and run it against a local
// server with a throwaway in-memory database, so they work offline. Set A1_UI_BASE_URL to run the
// same tests against a deployed dev environment instead (each test signs up its own labeled user and
// deletes it afterwards).
import { defineConfig, devices } from "@playwright/test";

const LOCAL_PORT = Number(process.env["A1_UI_PORT"] ?? 4399);
const REMOTE = process.env["A1_UI_BASE_URL"]?.replace(/\/$/, "");
const DEV_HOST = "a1-dev.cientocincostudio.com";

if (REMOTE && new URL(REMOTE).host !== DEV_HOST) {
  throw new Error(`A1_UI_BASE_URL must point at ${DEV_HOST}; these tests create and delete accounts and never run elsewhere.`);
}

export default defineConfig({
  testDir: "e2e",
  outputDir: "test-results",
  // A deployed environment answers in hundreds of milliseconds to seconds, not microseconds.
  timeout: REMOTE ? 120_000 : 30_000,
  expect: { timeout: REMOTE ? 30_000 : 5_000 },
  fullyParallel: true,
  workers: 2,
  retries: 0,
  reporter: [["list"]],
  use: {
    locale: "en-US",
    baseURL: REMOTE ?? `http://localhost:${LOCAL_PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: REMOTE
    ? []
    : {
        command: "npm run build && node --disable-warning=ExperimentalWarning scripts/dev-images.ts",
        url: `http://localhost:${LOCAL_PORT}/api/health`,
        // In-memory image storage too, so images can be tried without Cloudflare.
        // TRUST_PROXY: each test signs up from an address of its own (e2e/support.ts), or the suite would reach the limit per IP.
        // VITE_A1_INVARIANTS: the build checks the store's invariants, and e2e/support.ts fails a test on any break.
        env: { PORT: String(LOCAL_PORT), DATABASE_PATH: ":memory:", VITE_A1_INVARIANTS: "1", TRUST_PROXY: "1" },
        // Never reuse a server that happens to be on the port: it would not have a throwaway database.
        reuseExistingServer: false,
        timeout: 120_000,
      },
});
