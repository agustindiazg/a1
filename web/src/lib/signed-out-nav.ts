// Signed-out navigation: the landing page at "/", the sign-in form at "/login", sign-up at "/signup",
// and the password reset steps at "/forgot-password" and "/reset-password?token=…" (the emailed link).
// The store only routes signed-in screens, so these paths are read straight from the URL.
import { useSyncExternalStore } from "react";
import { getPendingInvite } from "./router";
import { signedOutScreenFor, type SignedOutScreenKind } from "./view-route";

type SignedOutPath = "/" | "/login" | "/signup" | "/forgot-password";

const NAV_EVENT = "a1:signed-out-nav";

function subscribeToPathname(onChange: () => void): () => void {
  window.addEventListener("popstate", onChange);
  window.addEventListener(NAV_EVENT, onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener(NAV_EVENT, onChange);
  };
}

/** Opens a signed-out screen and adds it to the history, so Back returns to the landing page. */
export function goToSignedOut(path: SignedOutPath): void {
  try {
    if (location.pathname !== path) history.pushState(null, "", path);
  } catch {
    // ignore in restricted environments
  }
  window.dispatchEvent(new Event(NAV_EVENT));
}

export function isStandaloneDisplay(): boolean {
  return document.documentElement.dataset["displayMode"] === "standalone";
}

export function useSignedOutScreen(): SignedOutScreenKind {
  const pathname = useSyncExternalStore(subscribeToPathname, () => location.pathname);
  return signedOutScreenFor(pathname, isStandaloneDisplay(), getPendingInvite() !== null);
}
