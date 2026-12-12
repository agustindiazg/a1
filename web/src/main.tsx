import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { applyAppEnv } from "./lib/env";
import { initPwaUpdater } from "./lib/pwa-update";
import "./styles.css";

applyAppEnv();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

initPwaUpdater();
