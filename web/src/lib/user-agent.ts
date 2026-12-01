// Turns a User-Agent string into a short "Chrome on macOS" label for the Devices project.

export type DeviceKind = "phone" | "tablet" | "desktop";
export type DeviceInfo = { browser: string | null; os: string | null; kind: DeviceKind };

const browsers: [RegExp, string][] = [
  [/\bEdg(?:e|A|iOS)?\//, "Edge"],
  [/\bOPR\/|\bOpera\b/, "Opera"],
  [/\bSamsungBrowser\//, "Samsung Internet"],
  [/\bFirefox\/|\bFxiOS\//, "Firefox"],
  [/\bCriOS\/|\b(?:Headless)?Chrome\/|\bChromium\//, "Chrome"],
  [/\bVersion\/[\d.]+.*Safari\//, "Safari"],
  [/\bcurl\//, "curl"],
  [/\bnode\b|\bundici\b/i, "Node.js"],
];

const systems: [RegExp, string][] = [
  [/\biPhone\b/, "iPhone"],
  [/\biPad\b/, "iPad"],
  [/\bAndroid\b/, "Android"],
  [/\bCrOS\b/, "ChromeOS"],
  [/\bMac OS X\b|\bMacintosh\b/, "macOS"],
  [/\bWindows\b/, "Windows"],
  [/\bLinux\b/, "Linux"],
];

export function parseUserAgent(ua: string | null): DeviceInfo {
  if (!ua) return { browser: null, os: null, kind: "desktop" };
  const browser = browsers.find(([re]) => re.test(ua))?.[1] ?? null;
  const os = systems.find(([re]) => re.test(ua))?.[1] ?? null;
  const kind: DeviceKind =
    os === "iPad" || (os === "Android" && !/\bMobile\b/.test(ua))
      ? "tablet"
      : os === "iPhone" || os === "Android" || /\bMobile\b/.test(ua)
        ? "phone"
        : "desktop";
  return { browser, os, kind };
}
