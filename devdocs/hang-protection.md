# Hang protection

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

Keeps the app responsive when the drive, a disc, the audio device or the network stops answering. Every wait has a time limit. When it runs out, the caller gets an error and the app carries on. Nothing needs a restart.

## Rules

- JS decides how long to wait, with `withTimeout()`. It doesn't cancel the work, it only stops waiting for it.
- Rust only limits its own blocking work: the CD reader's read budget and watchdog.
- JS limits are longer than the Rust ones they wrap, so Rust's clearer error usually arrives first.
- Every limit is a constructor option with a default, so tests use short ones and fake timers.
- The drive limits Rust enforces are set in one file, `src/lib/drive/driveTimings.json`, read by both sides. JS works its limits out from them in `driveTimings.ts`, and a test checks each is longer.
- Every limit that runs out is logged ([debug-log.md](debug-log.md)).

## Files

- `src/lib/async/withTimeout.ts`: `withTimeout(promise, { milliseconds, message })` and `TimeoutError`.
- `src/lib/drive/driveTimings.json`: `scsiCommandMs`, `cdReadBudgetMs`, `cdReaderWatchdogMs`.
- `src-tauri/src/timings.rs`: `DRIVE_TIMINGS`, the JSON read into Rust at build time.
- `src/lib/drive/driveTimings.ts`: `SPEED_CALL_TIMEOUT_MS`, `CHUNK_READ_TIMEOUT_MS`, `TOC_CHECK_TIMEOUT_MS`.
- `src-tauri/src/panic_guard.rs`: `catch_panic(scope, work)`.
- `src-tauri/src/disc/reader.rs`: `ReaderTimings` and the watchdog.

## Limits in Rust

- Startup: `spawn_reader()` doesn't touch the drive, so a slow drive can't stop the window opening.
- CD read budget, 20 s (`cdReadBudgetMs`, `ReaderTimings::read_budget`): `read_salvaging()` stops splitting a failing range and returns "the drive is not responding".
- CD reader watchdog, 45 s (`cdReaderWatchdogMs`, `ReaderTimings::watchdog`): a request the reader thread hasn't answered fails with "the drive stopped responding", and a new reader thread takes over. See [cd-bridge.md](cd-bridge.md).
- SCSI command, 10 s (`scsiCommandMs`): each drive-speed and CD-Text command on Linux (`SG_IO`) and Windows (pass-through).
- Panics: release builds unwind. `catch_panic` turns a panic in the reader thread or in either protocol handler into an error (or a 500), so the fetch always gets an answer.
- `close_audio_file` is async, so closing a file on a stuck disc doesn't block the main thread.

## Limits in JS

- `CDPlayer` chunk read, 60 s (`chunkTimeoutMs`, `CHUNK_READ_TIMEOUT_MS` = watchdog + 15 s): playback stops with "the drive is not responding", then the drive is checked.
- `CDPlayer` metadata lookup, 60 s (`metadataTimeoutMs`): the disc becomes playable with "Track N" titles.
- `DiscWatcher` TOC check, 50 s (`tocTimeoutMs`, `TOC_CHECK_TIMEOUT_MS` = watchdog + 5 s): counts as no disc; the next check tries again.
- `RustFileDecoder` open, 20 s (`openTimeoutMs`), and chunk read, 30 s (`chunkTimeoutMs`): `FilePlayer` pauses with a toast; Play carries on from the same point.
- `FilePlayer` tags, 10 s per file (`tagsTimeoutMs`): the file keeps its name as its title. Metadata cache, 3 s: read the tags from the files instead.
- `VolumeWatcher` listing, 10 s (`listTimeoutMs`): this check is skipped and the last list kept.
- `VolumeFilesLoader` file listing, 20 s (`listFilesTimeoutMs`): the disc isn't loaded.
- `DriveSpeedController` drive call, 25 s (`commandTimeoutMs`, `SPEED_CALL_TIMEOUT_MS` = 2 SCSI commands + 5 s): speed control turns off for that disc.
- `WebAudioHandler.resume()`, 3 s (`resumeTimeoutMs`): counts as an interruption. The player stays paused with "Audio output was interrupted".

## Limits

- A stuck drive call can't be cancelled. The thread making it stays blocked until the OS gives up, and any handle it holds may stop the disc ejecting until then.
- After a watchdog replacement, the new reader's first open can fail while the stuck one still holds the drive. That shows as an error, and the next check tries again.
- macOS reads go through native code with no timeout we set, so only the watchdog limits them.
- A panic on the main thread still ends the app.
- Tested with fakes (`cargo test`, `npm test`). Real hardware failures are tested by hand: eject mid-play, a badly scratched disc, unplugging a USB drive, losing Bluetooth output while paused.
