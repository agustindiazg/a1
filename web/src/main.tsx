import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { applyBrowserThemeColor, savedTheme } from "./lib/appearance";
import { applyAppEnv } from "./lib/env";
import { isAndroidBrowser } from "./lib/mobile-platform";
import { initPwaUpdater } from "./lib/pwa-update";
import "./styles.css";
import "./android.css";

applyAppEnv();
if (isAndroidBrowser(navigator)) {
  document.documentElement.dataset["mobilePlatform"] = "android";
  applyBrowserThemeColor(savedTheme());
  matchMedia("(max-width: 767px)").addEventListener("change", () => applyBrowserThemeColor(savedTheme()));
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

initPwaUpdater();
