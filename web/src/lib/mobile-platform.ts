type BrowserPlatform = {
  userAgent?: string;
  userAgentData?: { platform?: string };
};

/** A visual hint only. Never use platform detection to gate functionality. */
export function isAndroidBrowser(browser: BrowserPlatform): boolean {
  return browser.userAgentData?.platform?.toLowerCase() === "android" || /\bAndroid\b/i.test(browser.userAgent ?? "");
}
