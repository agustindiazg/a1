// One contract run: a fresh server, every scenario in order, and the shapes of what went over the wire.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeStorage } from "../fake-storage.ts";
import { startServer, subscribe } from "../helpers.ts";
import { signup, type Account, type Ctx } from "./context.ts";
import { Recorder, type Exchange } from "./recorder.ts";
import { authScenarios, meScenarios, sessionScenarios, tokenScenarios } from "./scenarios-account.ts";
import { adminScenarios, imageScenarios, leaveScenarios, linkScenarios, noteScenarios, sharingScenarios, tagScenarios, viewScenarios } from "./scenarios-more.ts";
import { dueReminder, projectScenarios, taskScenarios } from "./scenarios-tasks.ts";
import { merge, shapeOf, type Shape } from "./shape.ts";

export type Contract = { endpoints: Record<string, Exchange[]>; events: Record<string, Shape> };

type Stream = Awaited<ReturnType<typeof subscribe>>;

/** Every event in a stream so far, merged into one shape per event name. */
function eventShapes(raw: string): Map<string, Shape> {
  const shapes = new Map<string, Shape>();
  for (const block of raw.split("\n\n")) {
    const name = /^event: (.*)$/m.exec(block)?.[1];
    const data = /^data: (.*)$/m.exec(block)?.[1];
    if (name === undefined || data === undefined) continue;
    const shape = shapeOf(JSON.parse(data));
    const seen = shapes.get(name);
    shapes.set(name, seen === undefined ? shape : merge(seen, shape));
  }
  return shapes;
}

async function until(done: () => boolean, what: string, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function scenarios(ctx: Ctx, a: Account, b: Account): Promise<Stream> {
  const projectId = await projectScenarios(ctx, a);
  await taskScenarios(ctx, a, projectId);
  await sharingScenarios(ctx, a, b, projectId);
  const bStream = await subscribe(ctx.base, b.c.cookie); // b coming online: "presence" for a
  await noteScenarios(ctx, a, projectId);
  await linkScenarios(ctx, a, projectId);
  await imageScenarios(ctx, a, projectId);
  await tagScenarios(ctx, a, projectId);
  await viewScenarios(ctx, a, projectId);
  await meScenarios(ctx, a);
  await tokenScenarios(ctx, a);
  await ctx.rec.call(a.c, "GET /api/state"); // now with notes, people online, prefs and a shared project
  await leaveScenarios(ctx, a, b);
  await sessionScenarios(ctx);
  await adminScenarios(ctx, a);
  await ctx.rec.call(a.c, `DELETE /api/projects/${projectId}`);
  return bStream;
}

/** The stream endpoint itself: status and content type (its events are recorded through `subscribe`). */
async function recordStream(ctx: Ctx, a: Account): Promise<void> {
  const abort = new AbortController();
  const res = await ctx.rec.fetchRaw(a.c, "/api/events", abort.signal);
  abort.abort();
  await res.body?.cancel().catch(() => undefined);
}

export async function runContract(): Promise<Contract> {
  const dir = mkdtempSync(join(tmpdir(), "a1-contract-"));
  const storage = await startFakeStorage();
  const srv = await startServer(join(dir, "db"), { ...storage.env, LINK_PREVIEWS: "local", REMINDER_CHECK_MS: "100" });
  const ctx: Ctx = { rec: new Recorder(srv.base), base: srv.base, dbPath: join(dir, "db") };
  try {
    await authScenarios(ctx);
    const a = await signup(ctx, "contract_a");
    const b = await signup(ctx, "contract_b");
    await ctx.rec.call(a.c, "GET /api/state");
    const ringer = await signup(ctx, "contract_e");
    const aStream = await subscribe(ctx.base, a.c.cookie);
    const ringerStream = await subscribe(ctx.base, ringer.c.cookie);
    await recordStream(ctx, a);
    await dueReminder(ctx, ringer);
    const bStream = await scenarios(ctx, a, b);
    // The server checks due reminders every REMINDER_CHECK_MS; then one last event marks the end of the stream.
    await until(() => ringerStream.raw().includes("event: reminder"), "the due reminder", 5000);
    const seen = () => aStream.raw().split("event: project-seen").length;
    const before = seen();
    await a.c("POST", `/api/projects/${a.projectId}/seen`);
    await until(() => seen() > before, "the last event", 2000);
    for (const stream of [aStream, bStream, ringerStream]) stream.close();
    const events = eventShapes(`${aStream.raw()}\n\n${ringerStream.raw()}`);
    return { endpoints: Object.fromEntries([...ctx.rec.endpoints].sort(([x], [y]) => (x < y ? -1 : 1))), events: Object.fromEntries([...events].sort(([x], [y]) => (x < y ? -1 : 1))) };
  } finally {
    await srv.stop();
    storage.stop();
    rmSync(dir, { recursive: true });
  }
}
