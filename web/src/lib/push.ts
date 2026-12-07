// Client Web Push & Browser Notifications helper.

import { api } from "./api";
import { APP_ICON_URL } from "./env";

function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const buf = new ArrayBuffer(raw.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function ensurePushSubscription(): Promise<"subscribed" | "notifications-only" | "denied" | "unsupported"> {
  if (typeof Notification === "undefined") return "unsupported";
  let perm = Notification.permission;
  if (perm === "default") perm = await Notification.requestPermission();
  if (perm !== "granted") return "denied";

  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return "notifications-only";
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const { publicKey } = await api<{ publicKey: string }>("GET", "/api/push/public-key");
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    }
    const json = sub.toJSON();
    if (json.endpoint && json.keys?.["p256dh"] && json.keys?.["auth"]) {
      await api("POST", "/api/push/subscribe", { endpoint: json.endpoint, keys: json.keys });
      return "subscribed";
    }
    return "notifications-only";
  } catch {
    // PushManager may fail on non-HTTPS dev origins; fall back to tab-background Notifications API.
    return "notifications-only";
  }
}

export function showLocalNotification(title: string, body: string, projectId: number): void {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    const n = new Notification(title, { body, icon: APP_ICON_URL, tag: `a1-project-${projectId}` });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    // ignore environments where direct Notification constructor is restricted
  }
}

export type PushStatus = "on" | "off" | "denied" | "unsupported" | "local-only";

/** Whether this device gets push notifications, without asking for permission. */
export async function getPushStatus(): Promise<PushStatus> {
  if (typeof Notification === "undefined") return "unsupported";
  if (Notification.permission === "denied") return "denied";
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    return Notification.permission === "granted" ? "local-only" : "off";
  }
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    return sub && Notification.permission === "granted" ? "on" : "off";
  } catch {
    return "off";
  }
}

/** Stops push on this device: unsubscribes in the browser and tells the server to forget the endpoint. */
export async function disablePushSubscription(): Promise<void> {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  const { endpoint } = sub;
  await sub.unsubscribe();
  await api("DELETE", "/api/push/subscribe", { endpoint }).catch(() => {});
}
