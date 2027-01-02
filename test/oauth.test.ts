import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createGzip } from "node:zlib";
import type { Project, OAuthAppGrant, OAuthAuthorizePreview } from "../shared/types.ts";
import { newAccount, startServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
let BASE = "";
before(async () => {
  srv = await startServer();
  BASE = srv.base;
});
after(() => srv.stop());


function makePkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

const signup = newAccount;

async function callMcpWhoami(base: string, token: string, path = "/mcp") {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "whoami", arguments: {} } }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

test("OAuth 2.1 discovery metadata (RFC 9728 + RFC 8414) and DCR validation (RFC 7591)", async () => {
  const prm = await fetch(`${BASE}/.well-known/oauth-protected-resource`);
  assert.equal(prm.status, 200);
  assert.equal(prm.headers.get("access-control-allow-origin"), "*");
  const prmJson = (await prm.json()) as {
    resource: string;
    authorization_servers: string[];
    scopes_supported: string[];
  };
  assert.equal(prmJson.resource, `${BASE}/mcp`);
  assert.deepEqual(prmJson.authorization_servers, [BASE]);
  assert.ok(prmJson.scopes_supported.includes("tasks:write"));

  const prmRo = await fetch(`${BASE}/.well-known/oauth-protected-resource/mcp/readonly`);
  assert.equal(prmRo.status, 200);
  const prmRoJson = (await prmRo.json()) as { resource: string; scopes_supported: string[] };
  assert.equal(prmRoJson.resource, `${BASE}/mcp/readonly`);
  assert.deepEqual(prmRoJson.scopes_supported, ["read"]);

  const asMeta = await fetch(`${BASE}/.well-known/oauth-authorization-server`);
  assert.equal(asMeta.status, 200);
  const asJson = (await asMeta.json()) as {
    issuer: string;
    authorization_endpoint: string;
    token_endpoint: string;
    registration_endpoint: string;
    revocation_endpoint: string;
    code_challenge_methods_supported: string[];
    client_id_metadata_document_supported: boolean;
  };
  assert.equal(asJson.issuer, BASE);
  assert.equal(asJson.authorization_endpoint, `${BASE}/oauth/authorize`);
  assert.equal(asJson.token_endpoint, `${BASE}/oauth/token`);
  assert.equal(asJson.registration_endpoint, `${BASE}/oauth/register`);
  assert.equal(asJson.revocation_endpoint, `${BASE}/oauth/revoke`);
  assert.deepEqual(asJson.code_challenge_methods_supported, ["S256"]);
  assert.equal(asJson.client_id_metadata_document_supported, true);

  // DCR rejects insecure non-loopback http:// and fragment redirect URIs.
  const badHttp = await fetch(`${BASE}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Evil", redirect_uris: ["http://evil.example/cb"] }),
  });
  assert.equal(badHttp.status, 400);

  const badFrag = await fetch(`${BASE}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Frag", redirect_uris: ["https://claude.ai/cb#frag"] }),
  });
  assert.equal(badFrag.status, 400);

  const okReg = await fetch(`${BASE}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Claude Web",
      client_uri: "https://claude.ai",
      redirect_uris: ["https://claude.ai/api/mcp/auth_callback", "http://127.0.0.1:4321/cb"],
    }),
  });
  assert.equal(okReg.status, 201);
  const reg = (await okReg.json()) as { client_id: string; client_name: string };
  assert.ok(reg.client_id.startsWith("a1c_"));
  assert.equal(reg.client_name, "Claude Web");
});

test("OAuth 2.1 full PKCE flow, project scoping, RFC 8707 resource binding, refresh rotation + reuse detection, and app revocation", async () => {
  const alice = await signup(BASE, "oauth_alice");
  const { body: projectB } = await alice.c<Project>("POST", "/api/projects", { name: "Private B" });

  // Register client via DCR.
  const regRes = await fetch(`${BASE}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Claude Desktop OAuth",
      redirect_uris: ["http://127.0.0.1:54321/callback"],
    }),
  });
  assert.equal(regRes.status, 201);
  const { client_id: clientId } = (await regRes.json()) as { client_id: string };

  const pkce = makePkce();
  const redirectUri = "http://127.0.0.1:54321/callback";
  const qs = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
    scope: "read tasks:write",
    resource: `${BASE}/mcp`,
    state: "xyz123",
  });

  // Preview requires browser session.
  const preview = await alice.c<OAuthAuthorizePreview>("GET", `/api/oauth/authorize/preview?${qs}`);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.clientName, "Claude Desktop OAuth");
  assert.deepEqual(preview.body.requestedScopes, ["read", "tasks:write"]);
  assert.equal(preview.body.resource, `${BASE}/mcp`);

  // User approves with restriction to only their default project.
  const approved = await alice.c<{ redirectTo: string }>("POST", "/api/oauth/authorize", {
    clientId,
    redirectUri,
    codeChallenge: pkce.challenge,
    codeChallengeMethod: "S256",
    scopes: ["read", "tasks:write"],
    allowedProjectIds: [alice.projectId],
    resource: `${BASE}/mcp`,
    state: "xyz123",
  });
  assert.equal(approved.status, 200);
  const redirectUrl = new URL(approved.body.redirectTo);
  assert.equal(redirectUrl.searchParams.get("state"), "xyz123");
  const code = redirectUrl.searchParams.get("code")!;
  assert.ok(code.startsWith("a1code_"));

  // Wrong PKCE verifier fails without consuming a valid exchange? (Actually fails with 400 invalid_grant.)
  const wrongPkce = await fetch(`${BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: "a".repeat(64),
      resource: `${BASE}/mcp`,
    }),
  });
  assert.equal(wrongPkce.status, 400);

  // Valid PKCE exchange issues access_token + refresh_token.
  const tokRes = await fetch(`${BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: pkce.verifier,
      resource: `${BASE}/mcp`,
    }),
  });
  assert.equal(tokRes.status, 200);
  const tok1 = (await tokRes.json()) as {
    access_token: string;
    token_type: string;
    expires_in: number;
    refresh_token: string;
    scope: string;
  };
  assert.equal(tok1.token_type, "Bearer");
  assert.equal(tok1.expires_in, 3600);
  assert.ok(tok1.access_token.startsWith("a1o_"));
  assert.ok(tok1.refresh_token.startsWith("a1r_"));

  // Access token works on /mcp, reflects OAuth client name and project restriction, and doesn't clutter personal API tokens.
  const who = await callMcpWhoami(BASE, tok1.access_token);
  assert.equal(who.status, 200);
  assert.equal(who.body.result.structuredContent.token.name, "Claude Desktop OAuth");
  assert.deepEqual(who.body.result.structuredContent.token.allowedProjectIds, [alice.projectId]);

  // Task created via OAuth token gets createdVia = "Claude Desktop OAuth".
  const addRes = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${tok1.access_token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "add_tasks", arguments: { projectId: alice.projectId, tasks: [{ title: "OAuth task" }] } },
    }),
  });
  const addBody = (await addRes.json()) as { result: { structuredContent: { tasks: { createdVia: string }[] } } };
  assert.equal(addBody.result.structuredContent.tasks[0]!.createdVia, "Claude Desktop OAuth");

  // Cannot access Private B via OAuth token.
  const addDenied = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${tok1.access_token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "add_tasks", arguments: { projectId: projectB.id, tasks: [{ title: "Nope" }] } },
    }),
  });
  const addDeniedBody = (await addDenied.json()) as { result: { isError: boolean } };
  assert.equal(addDeniedBody.result.isError, true);

  // Personal API tokens project stays empty; connected OAuth apps project shows 1 grant.
  const personal = await alice.c<{ tokens: unknown[] }>("GET", "/api/tokens");
  assert.equal(personal.body.tokens.length, 0);
  const apps = await alice.c<{ apps: OAuthAppGrant[] }>("GET", "/api/oauth/apps");
  assert.equal(apps.body.apps.length, 1);
  assert.equal(apps.body.apps[0]!.clientName, "Claude Desktop OAuth");
  assert.deepEqual(apps.body.apps[0]!.allowedProjectIds, [alice.projectId]);

  // Refresh token rotation: old access token stops working, new access token works.
  const rotRes = await fetch(`${BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: tok1.refresh_token,
      client_id: clientId,
    }),
  });
  assert.equal(rotRes.status, 200);
  const tok2 = (await rotRes.json()) as { access_token: string; refresh_token: string };
  assert.notEqual(tok2.access_token, tok1.access_token);
  assert.notEqual(tok2.refresh_token, tok1.refresh_token);

  assert.equal((await callMcpWhoami(BASE, tok1.access_token)).status, 401);
  assert.equal((await callMcpWhoami(BASE, tok2.access_token)).status, 200);

  // Replay of rotated tok1.refresh_token triggers reuse detection and revokes the ENTIRE family (including tok2)!
  const replay = await fetch(`${BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: tok1.refresh_token,
      client_id: clientId,
    }),
  });
  assert.equal(replay.status, 400);
  assert.equal((await callMcpWhoami(BASE, tok2.access_token)).status, 401);
  const appsAfterReplay = await alice.c<{ apps: OAuthAppGrant[] }>("GET", "/api/oauth/apps");
  assert.equal(appsAfterReplay.body.apps.length, 0);
});

test("OAuth 2.1 RFC 8707 readonly resource isolation, RFC 7009 revocation, and Settings app disconnect", async () => {
  const alice = await signup(BASE, "oauth_res_alice");
  const regRes = await fetch(`${BASE}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Audit Client", redirect_uris: ["http://127.0.0.1:54322/cb"] }),
  });
  const { client_id: clientId } = (await regRes.json()) as { client_id: string };
  const pkce = makePkce();

  // Issue token bound strictly to /mcp/readonly.
  const approved = await alice.c<{ redirectTo: string }>("POST", "/api/oauth/authorize", {
    clientId,
    redirectUri: "http://127.0.0.1:54322/cb",
    codeChallenge: pkce.challenge,
    codeChallengeMethod: "S256",
    scopes: ["read"],
    resource: `${BASE}/mcp/readonly`,
  });
  const code = new URL(approved.body.redirectTo).searchParams.get("code")!;
  const tokRes = await fetch(`${BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      code,
      redirect_uri: "http://127.0.0.1:54322/cb",
      client_id: clientId,
      code_verifier: pkce.verifier,
      resource: `${BASE}/mcp/readonly`,
    }),
  });
  assert.equal(tokRes.status, 200);
  const { access_token: roToken } = (await tokRes.json()) as { access_token: string };

  // Accepted on /mcp/readonly, rejected with 401 on /mcp!
  assert.equal((await callMcpWhoami(BASE, roToken, "/mcp/readonly")).status, 200);
  assert.equal((await callMcpWhoami(BASE, roToken, "/mcp")).status, 401);

  // Disconnect from Settings (/api/oauth/apps/:familyId).
  const apps = (await alice.c<{ apps: OAuthAppGrant[] }>("GET", "/api/oauth/apps")).body.apps;
  assert.equal(apps.length, 1);
  assert.equal((await alice.c("DELETE", `/api/oauth/apps/${apps[0]!.familyId}`)).status, 204);
  assert.equal((await callMcpWhoami(BASE, roToken, "/mcp/readonly")).status, 401);

  // Also test RFC 7009 POST /oauth/revoke.
  const pkce2 = makePkce();
  const approved2 = await alice.c<{ redirectTo: string }>("POST", "/api/oauth/authorize", {
    clientId,
    redirectUri: "http://127.0.0.1:54322/cb",
    codeChallenge: pkce2.challenge,
    codeChallengeMethod: "S256",
    scopes: ["read"],
    resource: `${BASE}/mcp`,
  });
  const code2 = new URL(approved2.body.redirectTo).searchParams.get("code")!;
  const tok2 = (await (
    await fetch(`${BASE}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code: code2,
        redirect_uri: "http://127.0.0.1:54322/cb",
        client_id: clientId,
        code_verifier: pkce2.verifier,
      }),
    })
  ).json()) as { access_token: string; refresh_token: string };
  assert.equal((await callMcpWhoami(BASE, tok2.access_token)).status, 200);

  const revokeRes = await fetch(`${BASE}/oauth/revoke`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: tok2.refresh_token }),
  });
  assert.equal(revokeRes.status, 200);
  assert.equal((await callMcpWhoami(BASE, tok2.access_token)).status, 401);
});

test("OAuth 2.1 CIMD (MCP 2025-11-25 Client ID Metadata Document) works and enforces SSRF protection by default", async () => {
  // 1. Default server rejects loopback CIMD URLs (SSRF protection).
  const alice = await signup(BASE, "cimd_ssrf_alice");
  const pkce0 = makePkce();
  const ssrfQs = new URLSearchParams({
    response_type: "code",
    client_id: "https://localhost/client.json",
    redirect_uri: "http://127.0.0.1:9999/cb",
    code_challenge: pkce0.challenge,
    code_challenge_method: "S256",
  });
  const ssrfRes = await alice.c("GET", `/api/oauth/authorize/preview?${ssrfQs}`);
  assert.equal(ssrfRes.status, 400);

  // 2. With a local CIMD metadata server and ALLOW_LOCAL_CIMD=1, client authorizes without DCR!
  let cimdUrl = "";
  const cimdServer: Server = createServer((req, res) => {
    if (req.url === "/mcp-client.json") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          client_id: cimdUrl,
          client_name: "CIMD Assistant",
          client_uri: "https://assistant.example",
          redirect_uris: ["http://127.0.0.1:54329/cb"],
          token_endpoint_auth_method: "none",
        }),
      );
      return;
    }
    if (req.url === "/huge-client.json") {
      // A gzip stream that never ends: refused once 32 KB are in, long before the 5 s timeout (which is
      // all a client that reads the whole answer first would ever get to).
      res.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "gzip" });
      const gzip = createGzip();
      gzip.pipe(res);
      const spaces = Buffer.alloc(64 * 1024, " ");
      const pump = () => {
        while (!res.destroyed && gzip.write(spaces));
        if (!res.destroyed) gzip.once("drain", pump);
      };
      res.on("close", () => gzip.destroy());
      pump();
      return;
    }
    if (req.url === "/moved-client.json") {
      res.writeHead(302, { Location: "/mcp-client.json" }).end();
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => cimdServer.listen(0, "127.0.0.1", resolve));
  const cimdPort = (cimdServer.address() as AddressInfo).port;
  cimdUrl = `http://127.0.0.1:${cimdPort}/mcp-client.json`;

  const proc = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "server/index.ts"], {
    env: { ...process.env, PORT: "0", DATABASE_PATH: ":memory:", ALLOW_LOCAL_CIMD: "1" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const [first] = await once(proc.stdout, "data");
  const port = /localhost:(\d+)/.exec(String(first))?.[1];
  assert.ok(port);
  const cimdBase = `http://localhost:${port}`;

  try {
    const user = await signup(cimdBase, "cimd_alice");
    const pkce = makePkce();
    const qs = new URLSearchParams({
      response_type: "code",
      client_id: cimdUrl,
      redirect_uri: "http://127.0.0.1:54329/cb",
      code_challenge: pkce.challenge,
      code_challenge_method: "S256",
      scope: "read",
    });
    const prev = await user.c<OAuthAuthorizePreview>("GET", `/api/oauth/authorize/preview?${qs}`);
    assert.equal(prev.status, 200);
    assert.equal(prev.body.clientName, "CIMD Assistant");

    // A document past the size limit (however well it compresses) and a redirect are both refused.
    for (const [path, error] of [["/huge-client.json", /too large/], ["/moved-client.json", /Redirects/]] as const) {
      const other = new URLSearchParams(qs);
      other.set("client_id", `http://127.0.0.1:${cimdPort}${path}`);
      const started = Date.now();
      const refused = await user.c<{ error: string; error_description?: string }>("GET", `/api/oauth/authorize/preview?${other.toString()}`);
      assert.equal(refused.status, 400, path);
      assert.match(JSON.stringify(refused.body), error, path);
      assert.ok(Date.now() - started < 2000, `${path} was refused without waiting for the timeout`);
    }

    const app = await user.c<{ redirectTo: string }>("POST", "/api/oauth/authorize", {
      clientId: cimdUrl,
      redirectUri: "http://127.0.0.1:54329/cb",
      codeChallenge: pkce.challenge,
      codeChallengeMethod: "S256",
      scopes: ["read"],
    });
    assert.equal(app.status, 200);
    const code = new URL(app.body.redirectTo).searchParams.get("code")!;

    const tokRes = await fetch(`${cimdBase}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        redirect_uri: "http://127.0.0.1:54329/cb",
        client_id: cimdUrl,
        code_verifier: pkce.verifier,
      }),
    });
    assert.equal(tokRes.status, 200);
    const { access_token } = (await tokRes.json()) as { access_token: string };
    const who = await callMcpWhoami(cimdBase, access_token);
    assert.equal(who.status, 200);
    assert.equal(who.body.result.structuredContent.token.name, "CIMD Assistant");
  } finally {
    if (proc.exitCode === null) {
      proc.kill();
      await once(proc, "exit");
    }
    cimdServer.close();
  }
});

test("OAuth 2.1 RFC 8252 §7.3 allows ephemeral ports on registered loopback redirect URIs", async () => {
  const alice = await signup(BASE, "loopback_alice");
  const reg = (await (
    await fetch(`${BASE}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Codex Native",
        redirect_uris: ["http://127.0.0.1/callback/abc123", "https://app.example/cb"],
      }),
    })
  ).json()) as { client_id: string };

  const pkce = makePkce();
  const ephemeralUri = "http://127.0.0.1:52901/callback/abc123";

  // Ephemeral port on registered loopback URI succeeds.
  const prevOk = await alice.c<OAuthAuthorizePreview>(
    "GET",
    `/api/oauth/authorize/preview?${new URLSearchParams({
      response_type: "code",
      client_id: reg.client_id,
      redirect_uri: ephemeralUri,
      code_challenge: pkce.challenge,
      code_challenge_method: "S256",
    })}`,
  );
  assert.equal(prevOk.status, 200);
  assert.equal(prevOk.body.redirectUri, ephemeralUri);
  assert.equal(prevOk.body.redirectHost, "127.0.0.1:52901");

  // Different path on loopback is rejected.
  const badPath = await alice.c(
    "GET",
    `/api/oauth/authorize/preview?${new URLSearchParams({
      response_type: "code",
      client_id: reg.client_id,
      redirect_uri: "http://127.0.0.1:52901/callback/other",
      code_challenge: pkce.challenge,
      code_challenge_method: "S256",
    })}`,
  );
  assert.equal(badPath.status, 400);

  // Different port on non-loopback https URI is still rejected.
  const badHttpsPort = await alice.c(
    "GET",
    `/api/oauth/authorize/preview?${new URLSearchParams({
      response_type: "code",
      client_id: reg.client_id,
      redirect_uri: "https://app.example:8443/cb",
      code_challenge: pkce.challenge,
      code_challenge_method: "S256",
    })}`,
  );
  assert.equal(badHttpsPort.status, 400);

  // Approval redirects to the exact ephemeral port, and token exchange requires that exact port.
  const approved = await alice.c<{ redirectTo: string }>("POST", "/api/oauth/authorize", {
    clientId: reg.client_id,
    redirectUri: ephemeralUri,
    codeChallenge: pkce.challenge,
    codeChallengeMethod: "S256",
    scopes: ["read"],
  });
  assert.equal(approved.status, 200);
  const redirectOut = new URL(approved.body.redirectTo);
  assert.equal(redirectOut.origin + redirectOut.pathname, ephemeralUri);
  const code = redirectOut.searchParams.get("code")!;

  // Wrong port at token endpoint is rejected (RFC 6749 §4.1.3 exact match).
  const wrongPortTok = await fetch(`${BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      code,
      redirect_uri: "http://127.0.0.1:52902/callback/abc123",
      client_id: reg.client_id,
      code_verifier: pkce.verifier,
    }),
  });
  assert.equal(wrongPortTok.status, 400);

  // Exact ephemeral port succeeds.
  const goodTok = await fetch(`${BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      code,
      redirect_uri: ephemeralUri,
      client_id: reg.client_id,
      code_verifier: pkce.verifier,
    }),
  });
  assert.equal(goodTok.status, 200);
});
