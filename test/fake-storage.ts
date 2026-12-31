// A stand-in for the private R2 bucket: keeps objects in memory and answers signed PUT, GET (with
// Range) and DELETE requests the way the S3 API does. It checks expiry and signed headers; the
// signature itself is checked against AWS's published example in images.test.ts. Browsers may upload
// from any origin, like a bucket with the CORS rule in deploy/README.md.
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

type StoredObject = { bytes: Buffer; contentType: string; cacheControl: string };

function denied(req: IncomingMessage, query: URLSearchParams): boolean {
  const signedAt = (query.get("X-Amz-Date") ?? "").replace(
    /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/,
    "$1-$2-$3T$4:$5:$6Z",
  );
  const expired = !(Date.parse(signedAt) + Number(query.get("X-Amz-Expires")) * 1000 > Date.now());
  const missing = (query.get("X-Amz-SignedHeaders") ?? "")
    .split(";")
    .some((name) => name === "" || req.headers[name] === undefined);
  return expired || missing || !query.has("X-Amz-Signature") || req.headers.authorization !== undefined;
}

export async function startFakeStorage() {
  const objects = new Map<string, StoredObject>();
  const state = { down: false };

  const get = (req: IncomingMessage, res: ServerResponse, object: StoredObject) => {
    const range = /^bytes=0-(\d+)$/.exec(req.headers.range ?? "")?.[1];
    const headers = { "Content-Type": object.contentType, "Cache-Control": object.cacheControl };
    if (range === undefined) return res.writeHead(200, headers).end(object.bytes);
    const part = object.bytes.subarray(0, Number(range) + 1);
    const contentRange = `bytes 0-${part.length - 1}/${object.bytes.length}`;
    return res.writeHead(206, { ...headers, "Content-Range": contentRange }).end(part);
  };

  const put = (req: IncomingMessage, res: ServerResponse, key: string, bytes: Buffer) => {
    if (req.headers["if-none-match"] === "*" && objects.has(key)) return res.writeHead(412).end();
    const { "content-type": contentType = "", "cache-control": cacheControl = "" } = req.headers;
    objects.set(key, { bytes, contentType, cacheControl });
    return res.writeHead(200).end();
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://storage");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    if (state.down) return res.writeHead(500).end();
    if (denied(req, url.searchParams)) return res.writeHead(403).end();
    const key = url.pathname.replace(/^\/bucket\//, "");
    if (req.method === "PUT") return put(req, res, key, Buffer.concat(chunks));
    if (req.method === "DELETE") {
      objects.delete(key);
      return res.writeHead(204).end();
    }
    const object = objects.get(key);
    return object ? get(req, res, object) : res.writeHead(404).end();
  };

  const server = createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    if (req.method !== "OPTIONS") return void handle(req, res);
    const allowed = { "Access-Control-Allow-Methods": "PUT", "Access-Control-Allow-Headers": "content-type, cache-control, if-none-match" };
    res.writeHead(204, allowed).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP server");
  return {
    objects,
    state,
    env: {
      LINK_PREVIEWS: "0", // tests don't visit real sites
      R2_ENDPOINT: `http://127.0.0.1:${address.port}`,
      R2_BUCKET: "bucket",
      R2_ACCESS_KEY_ID: "test-key",
      R2_SECRET_ACCESS_KEY: "test-secret",
    },
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
