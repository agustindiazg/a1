// Device-local look: theme and density. Stored in localStorage, never synced.
// index.html applies the saved theme before first paint with the same rules as applyTheme().

import { storageGet } from "./storage";

export type Theme = "system" | "light" | "dark";
export type Density = "comfortable" | "compact";

export const THEME_KEY = "theme";
export const DENSITY_KEY = "density";

export function savedTheme(): Theme {
  const v = storageGet(THEME_KEY);
  return v === "light" || v === "dark" ? v : "system";
}

export function savedDensity(): Density {
  return storageGet(DENSITY_KEY) === "compact" ? "compact" : "comfortable";
}

const desktopThemeColor = { light: "#ffffff", dark: "#161719" } as const;
const mobileThemeColor = { light: "#f2f2f7", dark: "#000000" } as const;
const androidThemeColor = { light: "#f9f9ff", dark: "#111318" } as const;
const androidDevThemeColor = { light: "#f8f4e3", dark: "#17150e" } as const;

export function applyBrowserThemeColor(theme: Theme): void {
  const { mobilePlatform, env } = document.documentElement.dataset;
  const mobile = matchMedia("(max-width: 767px)").matches;
  const colors = !mobile ? desktopThemeColor : mobilePlatform !== "android" ? mobileThemeColor
    : env === "dev" ? androidDevThemeColor : androidThemeColor;
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const scheme = meta.media.includes("dark") ? "dark" : "light";
    meta.content = colors[theme === "system" ? scheme : theme];
  }
}

/**
 * `color-scheme` switches native controls and scrollbars. `data-theme` switches the tokens:
 * the build rewrites `light-dark()` into variables keyed on `prefers-color-scheme`, which
 * styles.css overrides per theme.
 */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  // Switch instantly: without this, every `transition-colors` element fades on its own schedule.
  const freeze = document.createElement("style");
  freeze.textContent = "*,*::before,*::after{transition:none!important}";
  document.head.append(freeze);
  root.style.colorScheme = theme === "system" ? "light dark" : theme;
  if (theme === "system") delete root.dataset["theme"];
  else root.dataset["theme"] = theme;
  applyBrowserThemeColor(theme);
  getComputedStyle(root).color; // apply the new colors while transitions are off
  requestAnimationFrame(() => freeze.remove());
}
