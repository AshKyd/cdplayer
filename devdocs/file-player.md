# FilePlayer

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

Plays audio files dropped onto the window (or found on an MP3 CD), as a playlist. The file counterpart of `CDPlayer` ([cd-player.md](cd-player.md)): it reads decoded audio from Rust ([file-decoder.md](file-decoder.md)) and feeds `WebAudioHandler` ([web-audio-handler.md](web-audio-handler.md)), so the visualiser and gapless joins work the same way.

## Files

- `src/lib/playback/FilePlayer.svelte.ts`: the class.
- `src/lib/files/FileDecoder.ts`: the `FileDecoder` interface (`durationSeconds`, `read()`, `seek()`, `close()`).
- `src/lib/files/RustFileDecoder.ts`: the real decoder, reading chunks from Rust.
- `src/lib/files/fileTrack.ts`: `FileTrack` and `createFileTrack()`.
- `src/lib/files/audioFiles.ts`: `isAudioPath()`, `audioPathsFrom()`.
- `src/lib/playback/resumePoint.ts`: the resume point shared with `CDPlayer`, `filesDiscKey()` and `resumeFileFor()`.

## API

- `new FilePlayer({ handler, openDecoder, readTags, prebufferSeconds, leadSeconds, onBeforePlay, onProblem, onReadRate, resumeStore, metadataStore, tagsTimeoutMs })`: all optional. `tagsTimeoutMs` (default 10 s) is the longest one file's tags may take; past it the file keeps its name as its title and the next file's tags are read. `resumeStore` defaults to `localStorageResumeStore()`; tests pass `memoryResumeStore()`. `metadataStore` defaults to `keyValueDiscMetadataStore()`; tests pass `memoryDiscMetadataStore()` (see the metadata cache in [file-metadata.md](file-metadata.md)). Tests pass a fake `handler` and `openDecoder(path)`. `onProblem(problem)` gets files that can't be played and warnings about damaged ones; the page shows them as toasts ([notifications.md](notifications.md)). `onReadRate(rate)` gets each opened file's `FileReadRate`, which the page passes to the drive ([drive-speed.md](drive-speed.md)).
- State (`$state`): `status` (`idle | loading | playing | buffering | paused`), `tracks` (the whole playlist), `currentIndex`, `positionSeconds`, `interrupted`. Derived: `current`, `durationSeconds`, `isActive`.
- `enqueue(paths, { play })`: adds to the playlist; starts playing the first new file if idle, unless `play` is `false`.
- `loadDisc({ paths, discKey, autoplay })`: replaces the playlist with an MP3 disc's files and resumes it if it was the last disc played (see Resuming). Tags and lengths come from the metadata cache when it was the last disc loaded.
- `playFrom(track)`, `playPause()`, `pause()`, `resume()`, `togglePause()`, `next()`, `previous()`, `seek(seconds)`, `stop()`, `clear()`, `destroy()`.
- `release()`: like `stop()` but leaves the handler alone. Called when another player takes the handler.
- `readWaveform(target)`: forwards to the handler, for the visualiser.

## Behaviour

- One `WebAudioHandler` is shared with `CDPlayer`. Each player's `onBeforePlay` calls the other's `release()`, and the page switches to that source. A run claims the handler's `onEnded` and `onInterruption` callbacks.
- `tracks` stays whole while playing (unlike the CD queue, where played tracks are removed). `stop()` keeps it; `clear()` empties it.
- The decode loop keeps `TARGET_LEAD_SECONDS` (30 s, shared with `CDPlayer` in `src/lib/playback/buffering.ts`) scheduled, then opens the next file while the lead is still ahead, so files join with no gap. Memory is that lead and no more. It reads one chunk each time the lead drops below the target (2 s, or 10 s for a file on a disc), so a file on a disc is read steadily rather than in bursts, and the drive stays spinning.
- `onReadRate`: called with a `FileReadRate` (`path`, and `sizeBytes / durationSeconds`, or 200 KB/s if unknown) each time a file is opened, including a reopen after a pause. Nothing is sent on a seek, an underrun or a stop, so the drive keeps one slow speed ([drive-speed.md](drive-speed.md)).
- The page opens files on the loaded disc with `readAhead: false` and `chunkSeconds: DISC_FILE_CHUNK_SECONDS` ([file-decoder.md](file-decoder.md)).
- Pausing closes the open decoder (`close_audio_file`), so the operating system can unmount or eject the disc the file is on. The loop reopens the file and seeks to the seconds already decoded (`decodedSeconds`) when it next needs audio, which is not until the lead has shrunk after resuming. A seek made while paused takes the place of that position.
- A `TrackSpan` per file (`trackNumber` is the playlist index) maps the handler's timeline back to file and position, as in `CDPlayer`.
- Starting holds the handler silent until `prebufferSeconds` (5 s) are decoded.
- `next()` and an in-buffer `seek()` use `handler.skipTo()` and are instant.
- Any other `seek()` in the file being decoded keeps its decoder open: it clears the scheduled audio, holds the handler silent, and the decode loop calls `decoder.seek()` after its current read finishes (`#pendingSeekSeconds`), then refills the prebuffer. If the loop has already moved on to the next file, the file is reopened instead (`#start()`).
- A file that can't be opened is skipped and reported through `onProblem` as an error. If nothing at all can be played the player goes `idle`. The decoder's `onDamagedAudio` (Rust skipped damaged packets) is reported once per file as a warning.
- File lengths (`FileTrack.durationSeconds`) are known once a file is opened.
- Every step of playback is written to the debug log as one `[file-player]` line, with its details attached: see "Playback story" in [debug-log.md](debug-log.md). Files are named by their place in the playlist (from 1), not their path.
- Nothing waits forever ([hang-protection.md](hang-protection.md)): opening a file and each chunk read have time limits in `RustFileDecoder`. A `TimeoutError` pauses the player with a warning toast, instead of leaving it `buffering` or skipping the file. The file is closed while paused, and Play reopens it where the last good read ended. The metadata cache gets 3 s before the tags are read from the files instead. If `resume()` finds the output won't start, the player stays `paused` with `interrupted` set, and carries on by itself if the output comes back.

## Resuming

- Only for a playlist loaded with `loadDisc()`. Dropped files are not saved, and stopping them leaves a disc's point alone.
- `discKey` is `filesDiscKey({ label, mountPath, paths })`: the disc's name and its playlist's paths relative to the disc, so the same disc mounted at another folder still matches.
- The file's index and position are saved when a run starts, on `pause()`, `next()` and `seek()`, and about once a second while playing.
- `loadDisc()` with the saved `discKey` plays from the saved file and position, paused there unless `autoplay`. Any other key clears the point and starts from the top.
- There is one point for both players, belonging to the last disc played, so an audio CD in between counts as a different disc too.
- Kept by `clear()` (the page clears the playlist on eject), closing the app, and the audio running out before the last file (files that can't be read, usually an eject). Cleared by `stop()`, `release()` and the last file playing out.

## Limits

- No cover art, and Last.fm ignores files.
- Titles and artists come from the file's tags when it has them, read after the files are added ([file-metadata.md](file-metadata.md)); otherwise the title is the file name.
- Needs Tauri: files are opened by path, which only the Tauri drop event or a disc listing gives. It does nothing in a plain browser.
- A dropped playlist is not saved (an MP3 disc's place is), and can't be reordered or have single files removed.
- A seek back into audio that has already played goes through the decoder again.
