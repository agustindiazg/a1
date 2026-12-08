// Shared state of a contract run: the recorder, the server, and the accounts the scenarios act as.
import { DatabaseSync } from "node:sqlite";
import { client, PW, type Client } from "../helpers.ts";
import type { Snapshot } from "../../shared/types.ts";
import type { Recorder } from "./recorder.ts";

export type Account = { c: Client; id: number; username: string; projectId: number };
export type Ctx = { rec: Recorder; base: string; dbPath: string };

/** Signs up through the recorder (so POST /api/signup is part of the contract). */
export async function signup(ctx: Ctx, username: string, userAgent?: string): Promise<Account> {
  const c = client(ctx.base, userAgent);
  const res = await ctx.rec.call(c, "POST /api/signup", { username, password: PW });
  if (res.status !== 200) throw new Error(`signup ${username}: ${res.status}`);
  const { body } = await c<Snapshot>("GET", "/api/state");
  const project = body.projects[0];
  if (!project) throw new Error(`signup ${username}: no starter project`);
  return { c, id: body.user.id, username, projectId: project.id };
}

export function makeSuperAdmin(ctx: Ctx, userId: number): void {
  const db = new DatabaseSync(ctx.dbPath);
  db.prepare("UPDATE users SET super_admin=1 WHERE id=?").run(userId);
  db.close();
}

/** The body of a response the scenario needs to go on, or a clear failure. */
export function bodyOf<T>(res: { status: number; body: T }, what: string): T {
  if (res.status < 200 || res.status >= 300) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}
