// Environment detection (development vs production) for visual differentiation.
// Dev applies a yellow accent theme, yellow app icon/favicon, "[DEV]" tab title, and subtle top bar.

export type AppEnv = "dev" | "prod";

function isLocalHostname(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]" ||
    hostname === "0.0.0.0" ||
    hostname.endsWith(".local")
  );
}

function detectAppEnv(): AppEnv {
  // The dev deployment (A1_ENV=development) tags the served page; see server/app-env.ts.
  if (typeof document !== "undefined" && document.documentElement.dataset["env"] === "dev") return "dev";
  const forced = import.meta.env.VITE_APP_ENV?.toLowerCase();
  if (forced === "dev" || forced === "development") return "dev";
  if (forced === "prod" || forced === "production") return "prod";
  if (import.meta.env.DEV) return "dev";
  if (typeof location !== "undefined" && isLocalHostname(location.hostname)) return "dev";
  return "prod";
}

export const APP_ENV: AppEnv = detectAppEnv();
export const IS_DEV_ENV: boolean = APP_ENV === "dev";
export const APP_ICON_URL: string = IS_DEV_ENV ? "/icon-dev.svg" : "/icon.svg";

/** Apply environment visual markers (data-env attribute, dev favicon, dev tab prefix). */
export function applyAppEnv(): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset["env"] = APP_ENV;
  if (!IS_DEV_ENV) return;
  if (!document.title.startsWith("[DEV] ")) {
    document.title = `[DEV] ${document.title}`;
  }
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="icon"], link[rel="apple-touch-icon"]')) {
    link.href = APP_ICON_URL;
  }
}
