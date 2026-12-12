// Characterization of live streams per principal: revoking a token ends only that token's streams,
// signing out other devices ends only their session streams, and token streams never get `views`.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { client, newAccount, PW, startServer, subscribe, type TestServer } from "./helpers.ts";

let srv: TestServer;
before(async () => {
  srv = await startServer();
});
after(() => srv.stop());

/** Opens /api/events as a token and resolves `ended` when the server closes it. */
async function tokenStream(secret: string) {
  const ctrl = new AbortController();
  const res = await fetch(`${srv.base}/api/events`, { headers: { Authorization: `Bearer ${secret}` }, signal: ctrl.signal });
  assert.equal(res.status, 200);
  let text = "";
  const ended = (async () => {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of res.body ?? []) text += decoder.decode(chunk);
      return true;
    } catch {
      return false;
    }
  })();
  return { ended, text: () => text, close: () => ctrl.abort() };
}

const within = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<"timeout">((r) => setTimeout(() => r("timeout"), ms))]);

test("revoking a token ends its streams only; session streams stay; tokens get no views events", async () => {
  const a = await newAccount(srv.base, "ps_streams");
  const mk = async (name: string) => (await a.c<{ secret: string; token: { id: number } }>("POST", "/api/tokens", { name, scopes: ["read"] })).body;
  const one = await mk("one");
  const two = await mk("two");
  const s1 = await tokenStream(one.secret);
  const s2 = await tokenStream(two.secret);
  const browser = await subscribe(srv.base, a.c.cookie);

  assert.equal((await a.c("POST", "/api/views", { name: "Mine", projectIds: [a.projectId] })).status < 300, true);
  await browser.next("views");
  assert.equal((await a.c("DELETE", `/api/tokens/${one.token.id}`)).status, 204);
  assert.equal(await within(s1.ended, 2000), true);
  assert.equal(await within(s2.ended, 300), "timeout");
  assert.equal(browser.ended(), false);
  assert.doesNotMatch(s2.text(), /event: views/);
  s2.close();
  browser.close();
});

test("signing out other sessions ends their streams, not this one's or token streams", async () => {
  const a = await newAccount(srv.base, "ps_signout");
  const laptop = client(srv.base, "laptop");
  assert.equal((await laptop("POST", "/api/login", { username: "ps_signout", password: PW })).status, 200);
  const tok = (await a.c<{ secret: string }>("POST", "/api/tokens", { name: "agent", scopes: ["read"] })).body;
  const agent = await tokenStream(tok.secret);
  const laptopStream = await subscribe(srv.base, laptop.cookie);
  const here = await subscribe(srv.base, a.c.cookie);
  assert.equal((await a.c("DELETE", "/api/me/sessions")).status < 300, true);
  await laptopStream.waitEnded();
  assert.equal(here.ended(), false);
  assert.equal(await within(agent.ended, 300), "timeout");
  agent.close();
  here.close();
});
