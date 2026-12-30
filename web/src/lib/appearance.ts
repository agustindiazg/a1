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

let appThemeColors: Map<HTMLMetaElement, string> | null = null;

function landingThemeColor(): string {
  return getComputedStyle(document.documentElement).getPropertyValue("--landing-background").trim();
}

/** Give the browser chrome the landing's background, then put back the app's colors. */
export function enterLandingTheme(): () => void {
  const root = document.documentElement;
  const metas = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
  const previous = new Map(metas.map((meta) => [meta, meta.content]));
  appThemeColors = previous;
  root.dataset["landing"] = "";
  const color = landingThemeColor();
  for (const meta of metas) meta.content = color;
  return () => {
    delete root.dataset["landing"];
    for (const [meta, content] of previous) meta.content = content;
    appThemeColors = null;
  };
}

const desktopThemeColor = { light: "#ffffff", dark: "#161719" } as const;
const mobileThemeColor = { light: "#f2f2f7", dark: "#000000" } as const;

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
  const colors = matchMedia("(max-width: 767px)").matches ? mobileThemeColor : desktopThemeColor;
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const scheme = meta.media.includes("dark") ? "dark" : "light";
    const color = colors[theme === "system" ? scheme : theme];
    if (appThemeColors) {
      appThemeColors.set(meta, color);
      meta.content = landingThemeColor();
    } else meta.content = color;
  }
   getComputedStyle(root).color; // apply the new colors while transitions are off
  requestAnimationFrame(() => freeze.remove());
}
