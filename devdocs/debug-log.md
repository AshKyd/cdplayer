# Debug log

One log file per launch, written by Rust and by both webviews, that users can send us when something goes wrong. Settings → About → "Show debug log" shows it in Finder (or File Explorer, or the file manager).

## Files

- `src-tauri/src/debug_log.rs`: `start()` (called first in `setup`), the `tauri-plugin-log` setup and the panic hook.
- `src/lib/debugLog/debugLog.ts`: `forwardConsoleToLog()`, `installGlobalErrorHandlers()`, `createLogger()`, `formatLogArguments()`.
- `src/lib/debugLog/tauriLogWriter.ts`: `tauriLogWriter`, which sends a line to `@tauri-apps/plugin-log`.
- `src/hooks.client.ts`: installs the forwarding and handlers in each window (`init`), and logs SvelteKit's own errors (`handleError`).
- `src/lib/components/DebugLogSettings/`: the "Show debug log" button (`DebugLogSettings`) and `debugLogPath()`.

## Where

Tauri's app log dir:

- macOS: `~/Library/Logs/com.ash.cdplayer/cdplayer.log`
- Windows: `%LOCALAPPDATA%\com.ash.cdplayer\logs\cdplayer.log`
- Linux: `~/.local/share/com.ash.cdplayer/logs/cdplayer.log`

## Behaviour

- On launch, `cdplayer.log` is renamed to `cdplayer-previous.log` (replacing the older one) and a new `cdplayer.log` starts. The previous one is kept because a user who hit a crash relaunches the app to find the button.
- The first line is the app name, version, OS and architecture.
- Each line is `[date][time][LEVEL][target] message`. Webview lines show the target `webview` only: the plugin's JS location is always `tauriLogWriter.ts`, so it is dropped (`shown_target`).
- Levels: our Rust code (`cdplayer_lib`) and the webviews from debug up; other crates from info up.
- Every `console.debug/log/info/warn/error` call in a window still prints, and is also written to the file (`log` as info). Values are joined as text; an `Error` keeps its stack.
- `createLogger(scope)` prints `[scope] {"message":…,…details}`, so lines can be searched by scope.
- Uncaught errors (`error`) and unhandled promise rejections (`unhandledrejection`) are logged at error level with their stack.
- A Rust panic is logged with its backtrace. Panics unwind: in the reader thread and the protocol handlers `catch_panic` turns one into an error and logs `[scope] recovered from a panic: ...`, and the app keeps running. A panic in another background thread ends only that thread; one on the main thread still ends the app.
- Every time limit that runs out is logged at warn, for example `[cd-player] Chunk read timed out`, `[disc-watcher] TOC check timed out`, `[web-audio] Audio output did not resume`, `[cd-reader] watchdog: ...` (error). See [hang-protection.md](hang-protection.md).
- Past 5 MB in one launch the file starts again, as a safety cap.
- Outside Tauri (Storybook, tests) nothing is forwarded.

## Limits

- Only the last launch before this one is kept.
- Anything logged before `setup` runs is lost.
- The file can hold file paths, disc device names and track names. Secrets must never be logged.
