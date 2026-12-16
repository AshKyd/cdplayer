# Window controls

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

Our own title bar on Windows: the main window has no native title bar, and the page draws Windows 11 minimise, maximise and close buttons in its top right corner. Windows 11 Snap Layouts still open over our maximise button. macOS keeps its overlay title bar ([visualisers.md](visualisers.md)); Linux keeps the native one.

## Files

- `src-tauri/tauri.windows.conf.json`: the main window with `decorations: false` (Windows only; merged over `tauri.conf.json`, so it repeats the whole window entry).
- `src-tauri/capabilities/default.json`: `core:window:allow-minimize`, `allow-toggle-maximize`, `allow-close` (and `allow-start-dragging` for the drag region).
- `src-tauri/src/snap_overlay.rs`, `commands.rs`: `set_snap_overlay` and `remove_snap_overlay`.
- `src/lib/window/windowControls.ts`: `tauriWindowControls()`, the Tauri side (`WindowControlsApi`).
- `src/lib/window/snapOverlay.ts`: `trackSnapOverlay()`, which keeps the overlay over the button and passes its events on.
- `src/lib/components/WindowControls/WindowControls.svelte` and `.stories.svelte`: the buttons (`platform="windows"` or `platform="mac"`, interactive with `api` or decorative without it), and stories for both styles.
- `src/lib/components/PlayerView/PlayerView.svelte`: `titlebar="windows"` leaves 32px at the top, makes `main` a drag region and draws the `windowControls` snippet top right; `titlebar="mac"` leaves room for traffic lights and draws `windowControls` top left when provided (used by website previews; macOS desktop uses native traffic lights).
- `src/routes/+page.svelte`: picks `titlebar` from the user agent and passes `<WindowControls api={tauriWindowControls()} />` on Windows.

## Behaviour

- Buttons are 46 × 32 with Windows 11 colours: a faint hover, a red close hover, glyphs dimmed when the window isn't in front. They are not tab stops, like the native ones.
- Any bare part of the page drags the window (`data-tauri-drag-region`). Double-clicking it maximises, and dragging it to a screen edge snaps, both handled by Tauri. Resizing from the edges and the shadow and rounded corners are Tauri's own for undecorated windows.
- The maximise button shows a restore glyph while maximised (`watchMaximized`, from resize events).
- Hidden in visualiser-only (fullscreen) mode. Drawn above the full-size cover.
- Logged as `[window-controls]` (button actions, maximised changes, errors) and `[snap-overlay]` (created, removed, errors). Bounds updates are not logged; they follow every step of a resize.

## Snap Layouts

Windows shows the Snap Layouts flyout only over a window that answers `WM_NCHITTEST` with `HTMAXBUTTON`. WebView2 covers the page with its own child window, so the page can't answer. CSS and the JS window API cannot get the flyout.

- `set_snap_overlay(bounds)` makes, or moves, a transparent child window of the main window over the button (CSS pixels, scaled by the window's DPI). It paints nothing and answers every hit test with `HTMAXBUTTON`.
- It swallows the pointer, so the button's `:hover` and `click` never fire. It emits `snap-overlay://enter`, `leave`, `press` and `click` to the window instead; `WindowControls` turns those into `hover` and `pressed` classes and calls `toggleMaximize()` on click. The decision stays in JS.
- `trackSnapOverlay` sends new bounds when the button or window resizes (deduplicated) and calls `remove_snap_overlay` when the button goes away.
- Commands do nothing on other platforms. On Windows 10 the overlay still works as a maximise button; Windows 10 has no flyout.

## Limits

- Microsoft says snapping needs a minimum width of 500 effective pixels or less; ours is 420.
- Only the main window has the custom title bar. The settings window keeps the native one.
- We considered `tauri-plugin-snap-layout` and `tauri-plugin-frame` (both MIT). They do the same with a script injected into every window; ours is about 200 lines with no new dependency.
- The flyout is a separate OS window, so screenshots taken with `PrintWindow` don't show it. Check it by hand.
