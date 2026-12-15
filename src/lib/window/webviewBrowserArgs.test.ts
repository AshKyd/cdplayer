import { describe, expect, it } from "vitest";
import tauriConfig from "../../../src-tauri/tauri.conf.json";
import tauriWindowsConfig from "../../../src-tauri/tauri.windows.conf.json";
import { WEBVIEW_BROWSER_ARGS } from "./webviewBrowserArgs";

describe("WEBVIEW_BROWSER_ARGS", () => {
  it.each([
    ["tauri.conf.json", tauriConfig],
    ["tauri.windows.conf.json", tauriWindowsConfig],
  ])("matches every window in %s, since WebView2 refuses windows with different flags", (_name, config) => {
    for (const window of config.app.windows) {
      expect(window.additionalBrowserArgs).toBe(WEBVIEW_BROWSER_ARGS);
    }
  });

  it("turns on the hardware media keys", () => {
    expect(WEBVIEW_BROWSER_ARGS).toContain("--enable-features=HardwareMediaKeyHandling");
  });
});
