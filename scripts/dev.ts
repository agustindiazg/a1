import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { createServer } from "vite";
import { listenForRequests } from "../server/index.ts";

// A linked worktree has a .git file. Stable preferred ports also keep IndexedDB
// and service worker origins stable across restarts. Each checkout owns its data/.
const linked = statSync(".git", { throwIfNoEntry: false })?.isFile();
const id = createHash("sha256").update(process.cwd()).digest("hex").slice(0, 10);
const offset = Number.parseInt(id, 16) % 10000;

async function startApi(): Promise<number> {
  const requested = process.env["PORT"];
  const preferred = linked ? 10000 + offset : 3000;
  try {
    return await listenForRequests(Number(requested ?? preferred), "127.0.0.1");
  } catch (error) {
    // Never point the proxy at whoever won a port race. Explicit ports must match.
    if (requested !== undefined || !(error instanceof Error && "code" in error && error.code === "EADDRINUSE"))
      throw error;
    return listenForRequests(0, "127.0.0.1");
  }
}

const apiPort = await startApi();
process.env["PORT"] = String(apiPort);
const requestedWeb = process.env["A1_WEB_PORT"];
const web = await createServer({
  server: {
    host: "127.0.0.1",
    port: Number(requestedWeb ?? (linked ? 20000 + offset : 5173)),
    strictPort: requestedWeb !== undefined,
  },
});
await web.listen();
const address = web.httpServer?.address();
if (!address || typeof address === "string") throw new Error("Expected a Vite TCP server");
// Cookies are host-scoped, so separate ports alone would still share the sid.
const host = linked || address.port !== 5173 ? `a1-${id}.localhost` : "localhost";
console.log(`A1 web on http://${host}:${address.port}`);
