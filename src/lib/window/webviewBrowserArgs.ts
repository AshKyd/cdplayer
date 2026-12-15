/**
 * Extra Chromium flags for WebView2 (Windows only; other platforms ignore them).
 *
 * - `--disable-features` and `--autoplay-policy` are wry's defaults (autoplay is on unless turned off), repeated
 *   because setting any arguments replaces them. Autoplay also lets the Now Playing bridge start its silent
 *   element before the user has clicked anything.
 * - `HardwareMediaKeyHandling` lets the keyboard's media keys reach the page's Media Session
 *   (see devdocs/now-playing.md). WebView2 leaves it off by default.
 *
 * Every window must use the same string: WebView2 won't create a window whose flags differ from the
 * others sharing its data directory. The main window gets it from `tauri.conf.json` (a test checks they
 * match), and windows opened from JS pass this.
 */
export const WEBVIEW_BROWSER_ARGS =
  "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required --enable-features=HardwareMediaKeyHandling";
