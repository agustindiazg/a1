// A1_ENV=development marks the dev deployment (a copy of prod next to it on the droplet). The same image
// serves both, so the server tags the page itself: <html data-env="dev"> switches the web app to its
// dev look (see web/src/lib/env.ts), and the PWA gets its own name and icon so both installs stay apart.

export const IS_DEV_DEPLOY = process.env["A1_ENV"] === "development";

/** The deployment people use. A server started by hand isn't it, even with prod's keys or a copy of its data. */
export const IS_PROD_DEPLOY = process.env["NODE_ENV"] === "production" && !IS_DEV_DEPLOY;

/** An environment variable, or "" when it isn't set. */
export function env(name: string): string {
  return (process.env[name] ?? "").trim();
}

export function devIndexHtml(html: string): string {
  return html
    .replace(/<html\b/, '<html data-env="dev"')
    .replace(/(name="apple-mobile-web-app-title" content=")[^"]*"/, '$1A1 Dev"')
    .replaceAll('href="/icon.svg"', 'href="/icon-dev.svg"');
}

export function devManifest(json: string): string {
  const manifest = JSON.parse(json) as { name?: string; short_name?: string; icons?: { src: string }[] };
  manifest.name = "A1 Dev";
  manifest.short_name = "A1 Dev";
  for (const icon of manifest.icons ?? []) icon.src = icon.src.replace("/icon.svg", "/icon-dev.svg");
  return JSON.stringify(manifest);
}
