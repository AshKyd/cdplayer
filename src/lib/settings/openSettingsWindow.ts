import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { WEBVIEW_BROWSER_ARGS } from "$lib/window/webviewBrowserArgs";

type WindowOptions = ConstructorParameters<typeof WebviewWindow>[1];

const SETTINGS_WINDOW_LABEL = "settings";

/** Opens the settings window, or brings it to the front if it is already open. */
export async function openSettingsWindow(): Promise<void> {
  const existing = await WebviewWindow.getByLabel(SETTINGS_WINDOW_LABEL);
  if (existing) {
    await existing.setFocus();
    return;
  }
  new WebviewWindow(SETTINGS_WINDOW_LABEL, {
    url: "/settings",
    title: "Settings",
    // Hidden until the page has rendered and the layout's `RevealWindow` shows it, so it never flashes blank.
    visible: false,
    width: 640,
    height: 520,
    minWidth: 400,
    minHeight: 300,
    // Not in the JS types, but Tauri passes it on to the window config. It must match the main window's.
    additionalBrowserArgs: WEBVIEW_BROWSER_ARGS,
  } as WindowOptions);
}
