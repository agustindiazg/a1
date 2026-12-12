import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { applyAppEnv } from "./lib/env";
import { isAndroidBrowser } from "./lib/mobile-platform";
import { initPwaUpdater } from "./lib/pwa-update";
import "./styles.css";
import "./android.css";

applyAppEnv();
if (isAndroidBrowser(navigator)) document.documentElement.dataset.mobilePlatform = "android";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

initPwaUpdater();
