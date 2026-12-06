import { createHash, timingSafeEqual } from "node:crypto";

/** In UAT, require an access key before serving the app or its API. Production is unchanged. */
export function createUatGate(enabled: boolean, key: string | undefined) {
  if (!enabled) return () => true;
  if (!key || key.length < 16 || !/^[!-~]+$/.test(key)) {
    throw new Error("A1_UAT_KEY must contain at least 16 printable ASCII characters, without spaces");
  }

  const digest = (value: string) => createHash("sha256").update(value).digest();
  const expected = digest(Buffer.from(`uat:${key}`).toString("base64"));
  return (method: string | undefined, pathname: string, authorization: string | undefined): boolean => {
    if (pathname === "/api/health" && (method === "GET" || method === "HEAD")) return true;
    const match = /^Basic ([A-Za-z0-9+/=]+)$/i.exec(authorization ?? "");
    return match !== null && timingSafeEqual(digest(match[1]!), expected);
  };
}
