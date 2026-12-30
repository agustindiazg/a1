// `npm run dev:images`: A1 with image storage, without Cloudflare. Everything (database and pictures) is in
// memory and gone when it stops. For trying images by hand and for the Apple live and browser tests.
// `npm run dev:images -- --web` also starts the web app, like `npm run dev`.
import { startFakeStorage } from "../test/fake-storage.ts";

const storage = await startFakeStorage();
Object.assign(process.env, storage.env);
process.env["DATABASE_PATH"] = ":memory:";
// After the variables: the server reads them as it loads.
if (process.argv.includes("--web")) await import("./dev.ts");
else {
  const { listenForRequests } = await import("../server/index.ts");
  await listenForRequests(Number(process.env["PORT"] ?? 3000), process.env["BIND_HOST"]);
}
