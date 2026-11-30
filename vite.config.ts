import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { execSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

function computeBuildId(isBuild: boolean): string {
  if (!isBuild) return "dev";
  let sha = "";
  try {
    sha = execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    // Container builds may omit .git; timestamp alone still uniquely identifies the build.
  }
  const stamp = Date.now().toString(36);
  return sha ? `${sha}-${stamp}` : stamp;
}

function pwaBuildMetaPlugin(buildId: string): Plugin {
  const outDir = fileURLToPath(new URL("./dist", import.meta.url));
  return {
    name: "a1-pwa-build-meta",
    configureServer(server) {
      server.middlewares.use("/version.json", (_req, res) => {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.end(JSON.stringify({ buildId: "dev" }));
      });
    },
    async closeBundle() {
      const payload = JSON.stringify({ buildId, builtAt: new Date().toISOString() });
      await writeFile(join(outDir, "version.json"), payload, "utf8");
      const swPath = join(outDir, "sw.js");
      try {
        const sw = await readFile(swPath, "utf8");
        if (sw.includes("__BUILD_ID__")) {
          await writeFile(swPath, sw.replaceAll("__BUILD_ID__", buildId), "utf8");
        }
      } catch {
        // sw.js missing only in unusual partial builds
      }
    },
  };
}

export default defineConfig(({ command }) => {
  const buildId = computeBuildId(command === "build");
  return {
    root: "web",
    define: {
      __APP_BUILD_ID__: JSON.stringify(buildId),
    },
    plugins: [react(), tailwindcss(), pwaBuildMetaPlugin(buildId)],
    resolve: {
      alias: { "@": fileURLToPath(new URL("./web/src", import.meta.url)) },
    },
    build: { outDir: "../dist", emptyOutDir: true },
    server: {
      // The API (and its live event stream), MCP, and OAuth endpoints run on the Node server.
      // Note: GET /oauth/authorize is served by the SPA (Vite in dev, index.html in prod).
      proxy: {
        "/api": "http://localhost:3000",
        "/mcp": "http://localhost:3000",
        "/.well-known": "http://localhost:3000",
        "/oauth/register": "http://localhost:3000",
        "/oauth/token": "http://localhost:3000",
        "/oauth/revoke": "http://localhost:3000",
      },
    },
  };
});
