# Now Playing

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

Shows the player in the OS media controls (macOS menubar Now Playing, media keys) and lets them control it. JS only; no Rust.

## Why it exists

- Without it the OS has no idea the app is playing: nothing in the menubar, and the keyboard media keys do nothing.
- The Media Session API does this on the web, so no native code is needed.
- It is not enough to call the API. WebKit only lists a page when an HTML media element is playing, and this app's sound comes from Web Audio. So a silent looping `<audio>` element plays alongside, only to make the page eligible. It is never used for sound or timing.

## Files

All in `src/lib/components/NowPlaying/`:

- `NowPlaying.svelte`: renders nothing. Takes `controls`, reads the shared now playing store ([now-playing-store.md](now-playing-store.md)), makes the bridge on mount, and calls `update()` from an `$effect`. Used once, in `src/routes/+page.svelte`.
- `NowPlayingBridge.ts`: `NowPlayingBridge`, plus `nowPlayingState(store)` which reads the now playing store, and `nowPlayingControls(player)` which maps the media keys to any object with the player methods.
- `silentAudio.ts`: `createSilentAudio()`, a looping silent `<audio>` built from an inline 16-bit WAV data URL (no asset to ship).
- `NowPlayingBridge.test.ts`.

## API

- `new NowPlayingBridge({ controls, mediaSession, audio, createMetadata, now })`: only `controls` is required. The rest default to the browser's and are replaced in tests.
- `update(state)`: sets the metadata, play state, position and the Next handler. Shows `ready` as paused. Clears everything for any other status that isn't an active playback state (`noDisc`, `loadingMetadata`).
- `clear()`: removes the player from the OS display and pauses the silent element.
- Handlers set: `play`, `pause`, `stop`, `previoustrack`, `seekto`, and `nexttrack` only while a track is queued after the current one.
- `NowPlayingControls`: `play` resumes from a pause, and `start` plays from the top. The Play key calls `start` while the player is `ready` and `play` otherwise. `nowPlayingControls(player)` maps `start` to `playPause()`.

## Behaviour

- The silent element plays whenever the player is playing, and pauses with it.
- Ready (a disc or MP3 disc loaded, nothing played yet): the OS is told "paused", with no position, and the silent element is started and paused once (primed). The OS only sends media keys to a page whose media element has played, so without this the keys did nothing until Play was clicked. It primes again after each `clear()`. Dropped files still appear only once they play, since the store isn't set before then.
- A refused `play()` (no autoplay yet) is logged once and retried on the next update.
- Logged as `[media-session]`: each media key (with the player's status), OS play state changes, the silent element starting or being refused. Not per frame.
- Title, artist, album and cover come from the now playing store. For a CD: MusicBrainz or CD-Text, the artist falling back to the album artist, "Track N" with no match. For files ([file-player.md](file-player.md)): the title, artist and album tags (the file name when there is no title tag). Files have no cover.
- The position is reported with `setPositionState()` only when first shown, when the play state or duration changes, or when it differs from the OS's own extrapolation by more than 1 s (a seek). Not every frame.
- The player showing is the source of truth. The OS buttons call its methods, and the silent element follows its state.

## Windows

- WebView2 doesn't pass hardware media keys to pages by default. Every window turns on Chromium's `HardwareMediaKeyHandling` feature through `additionalBrowserArgs`, set from `WEBVIEW_BROWSER_ARGS` in `src/lib/window/webviewBrowserArgs.ts`.
- The main window's copies are in `src-tauri/tauri.conf.json` and `tauri.windows.conf.json` (which replaces the whole window entry on Windows). Windows opened from JS (settings) pass the constant. WebView2 refuses a window whose flags differ from the others, so `webviewBrowserArgs.test.ts` checks they all match.
- Setting the arguments replaces wry's defaults (`--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required`), so the string repeats them. The autoplay policy is what lets the silent element be primed before the first click.
- Microsoft warns that browser flags can change or go away in any runtime update. If the keys stop working, check this flag first.

## Limits

- Checked on macOS in the Tauri webview (the entry appears in the menubar). On Windows, media keys work once playback has started; keys before the first play are not yet confirmed. Linux is untested.
- While ready, the metadata is empty (no track is chosen yet), so the OS shows whatever it shows for an untitled session.
- Cover art is the Cover Art Archive URL, loaded by the OS.

## Tests

- `NowPlayingBridge.test.ts` runs the bridge against a fake `MediaSession` and a fake audio element.
