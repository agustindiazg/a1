// GETs pages and files that people link to and OAuth client documents, and POSTs Web Push. The addresses are
// theirs, not ours, so a request may only reach the public internet: never this machine, its network or the
// host's metadata service. The address is checked when the connection is made, which a name that changes
// between a check and the request (DNS rebinding) can't get around.
import { lookup } from "node:dns";
import { get as httpGet, type IncomingMessage } from "node:http";
import { get as httpsGet, request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import type { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { env, IS_PROD_DEPLOY } from "./app-env.ts";

const MAX_REDIRECTS = 5;
const MAX_HEADER_BYTES = 32 * 1024;
const USER_AGENT = "Mozilla/5.0 (compatible; LinkPreview/1.0)";
/** For tests: they serve their pages from this machine, and nothing else is reached. */
const LOCAL_ONLY = !IS_PROD_DEPLOY && env("LINK_PREVIEWS") === "local";

const reservedV4 = new BlockList();
for (const range of [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24",
  "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24",
  "224.0.0.0/4", "240.0.0.0/4",
]) {
  const [net = "", bits] = range.split("/");
  reservedV4.addSubnet(net, Number(bits), "ipv4");
}
// Everything public in IPv6 is inside 2000::/3. Teredo and 6to4 carry an IPv4 address that could be a private one.
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
const reservedV6 = new BlockList();
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) {
  reservedV6.addSubnet(net, bits, "ipv6");
}

export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return !reservedV4.check(address, "ipv4");
  return version === 6 && publicV6.check(address, "ipv6") && !reservedV6.check(address, "ipv6");
}

/** The page is there but not for us, or isn't what it should be: asking again won't change it. */
export class RefusedError extends Error {}

const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, []);
    const [first] = addresses;
    if (!first || !addresses.every((a) => isPublicAddress(a.address))) {
      return callback(new RefusedError(`${hostname} isn't on the public internet`), []);
    }
    return options.all ? callback(null, addresses) : callback(null, first.address, first.family);
  });
};

function checkUrl(url: URL, localOnly: boolean): void {
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new RefusedError("Not an HTTP address");
  if (url.username || url.password) throw new RefusedError("The address has credentials");
  if (localOnly) {
    if (url.hostname !== "127.0.0.1") throw new RefusedError("Not on this machine");
    return;
  }
  if (url.port) throw new RefusedError("Not a web server's usual port");
  // An address written out is connected to without a lookup.
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isPublicAddress(host)) throw new RefusedError("Not on the public internet");
}

function open(url: URL, accept: string, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const get = url.protocol === "https:" ? httpsGet : httpGet;
    const options = {
      agent: false as const,
      signal,
      maxHeaderSize: MAX_HEADER_BYTES,
      headers: { Accept: accept, "Accept-Encoding": "gzip, deflate, br", "Accept-Language": "en,es;q=0.8", "User-Agent": USER_AGENT },
      lookup: publicLookup,
    };
    get(url, options, resolve)
      .on("error", reject)
      .on("upgrade", (_res, socket) => {
        socket.destroy();
        reject(new RefusedError("Answered 101"));
      })
      .on("close", () => reject(new Error("Closed without an answer"))); // does nothing after an answer
  });
}

function decoded(res: IncomingMessage): Readable {
  const encoding = (res.headers["content-encoding"] ?? "identity").trim().toLowerCase();
  if (encoding === "" || encoding === "identity") return res;
  const decoder =
    encoding === "gzip" || encoding === "x-gzip" ? createGunzip()
    : encoding === "deflate" ? createInflate()
    : encoding === "br" ? createBrotliDecompress()
    : null;
  if (!decoder) throw new RefusedError(`Unknown encoding ${encoding}`);
  res.on("error", (err) => decoder.destroy(err));
  return res.pipe(decoder);
}

export type PublicFile = { url: string; contentType: string; body: Buffer; /** There was more than `maxBytes`. */ cut: boolean };

/** Where an answer redirects to, or null when it's the answer itself. Throws for any other than 200. */
function redirectOf(res: IncomingMessage, url: URL): URL | null {
  const { statusCode: status = 0, headers: { location } } = res;
  if (status === 200) return null;
  if (status >= 300 && status < 400 && location) {
    if (!URL.canParse(location, url)) throw new RefusedError("Redirects nowhere");
    return new URL(location, url);
  }
  if (status === 408 || status === 429 || status >= 500) throw new Error(`Answered ${status}`);
  throw new RefusedError(`Answered ${status}`);
}

async function readUpTo(res: IncomingMessage, maxBytes: number): Promise<{ body: Buffer; cut: boolean }> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of decoded(res) as AsyncIterable<Buffer>) {
    chunks.push(chunk);
    size += chunk.length;
    if (size > maxBytes) break;
  }
  return { body: Buffer.concat(chunks).subarray(0, maxBytes), cut: size > maxBytes };
}

export type FetchPublicOptions = {
  accept: string;
  maxBytes: number;
  signal: AbortSignal;
  /** Default 5. 0 refuses any redirect. */
  maxRedirects?: number;
  /** For tests, never in prod: reach only 127.0.0.1 instead of only the public internet. */
  localOnly?: boolean;
};

/**
 * Follows redirects to a 200 answer and reads up to `maxBytes` of it. Throws RefusedError when there's no point in retrying.
 * Give `signal` a timeout: a server that answers a byte at a time would hold on to us.
 */
export async function fetchPublic(address: string, opts: FetchPublicOptions): Promise<PublicFile> {
  const localOnly = LOCAL_ONLY || (!IS_PROD_DEPLOY && opts.localOnly === true);
  const maxRedirects = opts.maxRedirects ?? MAX_REDIRECTS;
  let url = new URL(address);
  for (let hop = 0; hop <= maxRedirects; hop++) {
    checkUrl(url, localOnly);
    const res = await open(url, opts.accept, opts.signal);
    try {
      const next = redirectOf(res, url);
      if (!next) return { url: url.href, contentType: (res.headers["content-type"] ?? "").toLowerCase(), ...(await readUpTo(res, opts.maxBytes)) };
      url = next;
    } finally {
      res.destroy();
    }
  }
  throw new RefusedError("Redirects too many times");
}

/** Whether an address someone gave us is HTTPS on a public host: checked once more, when connecting, by `postPublic`. */
export function isPublicHttpsUrl(address: string): boolean {
  const url = URL.parse(address);
  if (!url || url.protocol !== "https:") return false;
  try {
    checkUrl(url, LOCAL_ONLY);
    return true;
  } catch {
    return false;
  }
}

/**
 * POSTs `body` to an HTTPS address someone gave us (a Web Push endpoint) and answers its status. Like `fetchPublic`
 * it reaches only the public internet; it never follows a redirect and doesn't read the answer.
 */
export async function postPublic(
  address: string,
  opts: { headers: Record<string, string>; body: Uint8Array; signal: AbortSignal },
): Promise<number> {
  const url = new URL(address);
  if (url.protocol !== "https:") throw new RefusedError("Not an HTTPS address");
  checkUrl(url, LOCAL_ONLY);
  return await new Promise((resolve, reject) => {
    const req = httpsRequest(url, {
      method: "POST",
      agent: false,
      signal: opts.signal,
      maxHeaderSize: MAX_HEADER_BYTES,
      headers: { ...opts.headers, "Content-Length": String(opts.body.byteLength) },
      lookup: publicLookup,
    }, (res) => {
      res.destroy();
      resolve(res.statusCode ?? 0);
    });
    req
      .on("error", reject)
      .on("upgrade", (_res, socket) => {
        socket.destroy();
        reject(new RefusedError("Answered 101"));
      })
      .on("close", () => reject(new Error("Closed without an answer"))); // does nothing after an answer
    req.end(opts.body);
  });
}
