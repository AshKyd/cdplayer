# Webview support

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

The frontend targets Safari 26.0. This is the oldest webview the app ships with or expects.

## Webviews

- Linux AppImage: bundles the WebKitGTK of the build image, Ubuntu 22.04 (2.50, about Safari 26.0). See [docker-build.md](docker-build.md).
- Linux `.deb` and `.rpm`: use the system's WebKitGTK 4.1. Ubuntu 22.04 and 24.04 get WebKitGTK security updates, so supported releases are at 2.50 or newer. A distro that stops updating WebKitGTK falls behind.
- macOS: `WKWebView` is the system WebKit, which updates with Safari. Safari 26 needs macOS 14 or newer. `tauri.conf.json` sets no `minimumSystemVersion`, so Tauri's default (10.13) still lets older macOS install the app.
- Windows: WebView2, an evergreen Chromium. Not a constraint.

## Files

- `vite.config.js`: `build.target` is `["safari26"]`. Vite (Oxc for JS, Lightning CSS for CSS) rewrites syntax newer than that. It does not add polyfills for APIs.

## Behaviour

- Newer JS APIs and CSS features that can't be rewritten must be checked by hand before use, against Safari 26.0.
- Features in use that set the floor: view transitions (`document.startViewTransition` in `withViewTransition.ts`, `view-transition-name`; Safari 18), `@property` (`themeTransition.css`; Safari 16.4), `color-mix()`, `oklch()`, `backdrop-filter`, popovers, the Media Session API. All are in Safari 26.0.

## Limits

- The check of the frontend was a search of `src`, not a test in Safari 26.0 or WebKitGTK 2.50.
