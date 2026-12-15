# Debug log

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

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

## Playback story

`CDPlayer` and `FilePlayer` write one info line per step they take, so the log reads as what the player did, in order. Each line's message is the step in plain words; its JSON holds the details. Scopes are `[cd-player]` and `[file-player]`; tracks are numbers and files are their place in the playlist (from 1), never paths or titles.

- `run`: on every line. Each play, restart or stop starts a new run, so the lines of one run can be followed when they interleave.
- A run opens with why it started: "Play track 5", "Play from track 5", "Previous track (4)", "Next track (6), not buffered: restarting", "Seek to 1:30, not buffered: restarting", "Carry on from the saved point", "Autoplay the disc". With it: `queue`, `from`, `wasPlaying`, `cut` (`WebAudioHandler.lastCut`) and `output` (`outputSnapshot()`).
- Then "Holding the audio silent while buffering" (`suspend`: a `SuspendReport`), "First audio read from the disc" or "First audio decoded" (`readMs`, `sinceStartMs`, `unreadableSectors`, `opening`), and "Buffered enough: playing" (`leadSeconds`, `before`: the output before `resume()`, `resumed`, `resumeMs`).
- Other steps: "Next track (N), already buffered" and "Seek to m:ss, already buffered" (with `cut`), "Now playing track N" (gapless), "Paused at m:ss" (`suspend`), "Resumed" (`before`, `resumed`), "Ran out of audio, buffering", "Audio flowing again", "The system stopped the audio" and "...started the audio again", "Cleared the queue", "Added ... to the queue", and stops with their reason ("Stopped", "Reached the end of the queue", "Stopped: reading the disc failed", "Disc removed: stopped playback").
- Nothing is logged per chunk or per frame. `opening` is worked out once per run, from the first 200 ms.

For a scratch or click when a track starts, look at:

- `latencyMs.used` on the run's opening line: `base` or `none` means the webview gave no real output latency, so the drain wait (`drainMs`) may be too short, especially on Bluetooth.
- `suspend.suspended` and `suspend.gainAtSuspend` on "Holding the audio silent while buffering": the output should have been suspended at a gain near 0.
- `before.state` and `before.gain` on "Buffered enough: playing": `suspended` and `0` mean the fade-in started from silence.
- `opening` on the first-audio line: a high `peak` or `largestJump` at the start of a track means the noise is in the data read from the disc or file, not made by the output.

## Limits

- Only the last launch before this one is kept.
- Anything logged before `setup` runs is lost.
- The file can hold file paths, disc device names and track names. Secrets must never be logged.
