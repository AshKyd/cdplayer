# Hang protection

Keeps the app responsive when the drive, a disc, the audio device or the network stops answering. Every wait has a time limit. When it runs out, the caller gets an error and the app carries on. Nothing needs a restart.

## Rules

- JS decides how long to wait, with `withTimeout()`. It doesn't cancel the work, it only stops waiting for it.
- Rust only limits its own blocking work: the CD reader's read budget and watchdog.
- JS limits are longer than the Rust ones they wrap, so Rust's clearer error usually arrives first.
- Every limit is a constructor option with a default, so tests use short ones and fake timers.
- Every limit that runs out is logged ([debug-log.md](debug-log.md)).

## Files

- `src/lib/async/withTimeout.ts`: `withTimeout(promise, { milliseconds, message })` and `TimeoutError`.
- `src-tauri/src/panic_guard.rs`: `catch_panic(scope, work)`.
- `src-tauri/src/disc/reader.rs`: `ReaderTimings` and the watchdog.

## Limits in Rust

- Startup: `spawn_reader()` doesn't touch the drive, so a slow drive can't stop the window opening.
- CD read budget, 20 s (`ReaderTimings::read_budget`): `read_salvaging()` stops splitting a failing range and returns "the drive is not responding".
- CD reader watchdog, 45 s (`ReaderTimings::watchdog`): a request the reader thread hasn't answered fails with "the drive stopped responding", and a new reader thread takes over. See [cd-bridge.md](cd-bridge.md).
- Panics: release builds unwind. `catch_panic` turns a panic in the reader thread or in either protocol handler into an error (or a 500), so the fetch always gets an answer.
- `close_audio_file` is async, so closing a file on a stuck disc doesn't block the main thread.

## Limits in JS

- `CDPlayer` chunk read, 60 s (`chunkTimeoutMs`): playback stops with "the drive is not responding", then the drive is checked.
- `CDPlayer` metadata lookup, 60 s (`metadataTimeoutMs`): the disc becomes playable with "Track N" titles.
- `DiscWatcher` TOC check, 50 s (`tocTimeoutMs`): counts as no disc; the next check tries again.
- `RustFileDecoder` open, 20 s (`openTimeoutMs`), and chunk read, 30 s (`chunkTimeoutMs`): the file is skipped with a toast.
- `FilePlayer` tags, 10 s per file (`tagsTimeoutMs`): the file keeps its name as its title. Metadata cache, 3 s: read the tags from the files instead.
- `VolumeWatcher` listing, 10 s (`listTimeoutMs`): this check is skipped and the last list kept.
- `VolumeFilesLoader` file listing, 20 s (`listFilesTimeoutMs`): the disc isn't loaded.
- `DriveSpeedController` drive call, 15 s (`commandTimeoutMs`): speed control turns off for that disc.
- `WebAudioHandler.resume()`, 3 s (`resumeTimeoutMs`): counts as an interruption. The player stays paused with "Audio output was interrupted".

## Limits

- A stuck drive call can't be cancelled. The thread making it stays blocked until the OS gives up, and any handle it holds may stop the disc ejecting until then.
- After a watchdog replacement, the new reader's first open can fail while the stuck one still holds the drive. That shows as an error, and the next check tries again.
- macOS reads go through native code with no timeout we set, so only the watchdog limits them.
- A panic on the main thread still ends the app.
- Tested with fakes (`cargo test`, `npm test`). Real hardware failures are tested by hand: eject mid-play, a badly scratched disc, unplugging a USB drive, losing Bluetooth output while paused.
