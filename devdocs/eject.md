# Eject

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

Ejects the disc in the drive from an eject button, for audio, data and MP3 CDs.

## Files

- `src-tauri/src/disc/eject.rs`: `eject_disc()`, the OS eject per platform.
- `src-tauri/src/commands.rs`: the `eject_disc` command.
- `src/lib/drive/DiscEjector.svelte.ts`: `DiscEjector`, which calls the command.
- `src/lib/components/TransportControls/TransportControls.svelte`: the button (see [ui.md](ui.md)).
- `src/lib/drive/canEject.ts`: `canEject()`, which decides when the button shows.
- `src/routes/+page.svelte`: passes the players' state to `canEject()` and wires `DiscEjector` to the watchers.

## Rust

- `eject_disc` first calls `DiscHandle::release()`, so the reader isn't holding the drive open (an open handle stops the OS ejecting). Then it runs the OS eject, off the main thread.
- macOS: `drutil eject`. Linux: `eject` (util-linux, the default drive). Both are run as programs, killed after 20 s (`EJECT_TIMEOUT`).
- Windows: the MCI command `set cdaudio door open`. Untested on a real drive.
- Only the first or default drive is ejected, matching the reader, which only uses the first drive.
- Logged as `[eject] eject -> {result} in {ms} ms`.

## JS

- `DiscEjector.eject()` calls the command with a 30 s limit. `ejecting` is true until it answers; a second press meanwhile does nothing.
- On success it calls `onEjected`: the page runs `player.checkDisc()` and `volumeLoader.checkNow()`, so the empty drive shows straight away.
- On failure it calls `onProblem` with a "Couldn't eject the disc" toast (key `eject`) and logs the error.
- Options: `ejectCommand` (tests pass a fake), `onEjected`, `onProblem`, `timeoutMs`.

## When the button shows

- Only while the active player is paused or stopped (including when an album finishes). Then `CDPlayer` reads nothing and `FilePlayer` holds no file open, so nothing in the app blocks the eject.
- In files mode, only for files on the loaded disc: the paused file, or any playlist file when stopped. Dropped files may not be on a disc.
- The players treat it like a hardware eject, which keeps the resume point: the same disc put back carries on.

## Tests

- `canEject.test.ts`: paused and stopped CDs and disc files, playing, no disc, and dropped files.
- `DiscEjector.svelte.test.ts`: success, a second press while ejecting, a refused eject, and a command that never answers.
- `eject.rs`: the program runner (success, a failure with its message, a stuck program killed at the timeout, a missing program).
- `reader.rs`: `release()` closes the drive at once and the next read opens it again.

## Limits

- Not offered while playing, loading or buffering, or with nothing loaded.
- An app outside this one holding the disc open can still stop the eject; the OS's error is shown in the toast.
