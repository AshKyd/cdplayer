# CD bridge (Rust)

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

Reads an audio CD in Rust and gives the frontend its track list and raw audio, in chunks.

## Files

- `src-tauri/src/lib.rs`: starts the reader, registers the `cd-track` protocol and the `get_toc` command.
- `src-tauri/src/disc/mod.rs`: `Disc`, `Toc`, `Track`, `SectorSource` and constants.
- `src-tauri/src/disc/reader.rs`: `spawn_reader()`, `spawn_reader_with()` and `DiscHandle`.
- `src-tauri/src/disc/read_speed.rs`: `ReadSpeedState` and `request()`, the read speed asked of the drive.
- `src-tauri/src/protocol.rs`: the `cd-track` URI scheme.
- `src-tauri/src/commands.rs`: `get_toc` and `DiscState`.
- `src-tauri/src/panic_guard.rs`: `catch_panic()`, used by the reader thread and the protocol handler ([hang-protection.md](hang-protection.md)).

## Disc access

- Uses the `cd-da-reader` crate (MIT). No native C libraries.
- `Disc::open_default()` opens the first drive with an audio CD, and keeps its path for the CD-Text read.
- `Disc::read_toc()` returns a `Toc`: `tracks` and `leadout_sector`.
- `Track` has `number`, `first_sector`, `last_sector` and `is_audio`.
- A track ends where the next one starts, or at the lead-out. Before a data session, 11,400 sectors (`SESSION_GAP_SECTORS`) are left out.
- `Disc::read_sectors(start_sector, sector_count, deadline)` returns a `ReadOutcome`: raw PCM (16-bit, 44.1 kHz, stereo, 2352 bytes per sector) and `unreadable_sectors`.
- Read speed (`disc/read_speed.rs`):
  - The crate never sends a speed request (`ReadSpeed::Unchanged`). It sent one before every read and failed the read if the drive refused it.
  - Instead, the first read after each open asks for 4x (`PLAYBACK_KB_PER_SECOND`, 706 KB/s) through `volumes::drive_speed` ([drive-speed.md](drive-speed.md)). 4x is the slowest most drives take: playback only needs 1x, and 4x fills the 5 s prebuffer after a seek in about a second, without the noise of full speed.
  - A refused request is logged (`[cd-reader]`, warn) and ignored. The drive reads at its own speed.
  - If a clean read of at least 1 s of audio runs slower than 2x real time (`MIN_PLAYBACK_MULTIPLE`), the drive gets its own speed back (65535) and is remembered for the rest of the run, so later opens leave it alone. The first clean read after slowing isn't judged, since it includes the re-spin.
  - The decisions are in `ReadSpeedState`, which has no drive calls.
- Sector numbers are the crate's LBAs. Only `disc` uses their meaning.

## Error handling

- Error correction (CIRC) is done by the drive hardware, not by us or the crate. The crate does not request C2 error flags, so a sector the drive "corrects" badly is not detected.
- The crate retries a failed read: 4 attempts, 20 to 300 ms backoff, and later attempts ask for fewer sectors (down to 1). If the range still fails it returns one error for the whole range, discarding sectors it had read.
- `read_salvaging()` (in `disc/mod.rs`) handles that. On failure it splits the range in half and reads each half, down to single sectors. A single sector that still fails is replaced with silence (2352 zero bytes) and counted in `unreadable_sectors`. Neighbouring sectors are kept.
- A read that needed salvaging logs one warning (`[cd-reader] read of N sectors at S needed salvaging: ...`): the failed reads, which sectors were sent as silence (as runs, e.g. `5-7, 9`), the time taken, whether it was kept or gave up, and the last drive error. A clean read logs nothing. Retries inside the crate that end in success are not seen here; `CDPlayer` logs those as slow reads.
- It gives up with an error when every sector in the range failed, or more than 32 (`MAX_UNREADABLE_SECTORS_PER_READ`) did. That means the disc or drive is gone (for example ejected), and silence would hide it.
- Splitting keeps the number of failing reads to about `log2(range)` per bad sector. A failing read can still take seconds, so playback may stall near damage.
- Each read has a time budget (`ReaderTimings::read_budget`, 20 s). Once a read fails after the budget has run out, `read_salvaging()` stops splitting and returns `DRIVE_NOT_RESPONDING` ("the drive is not responding"). Each failed call can take the drive's whole timeout (30 s per attempt on Linux and Windows), so without this a badly damaged disc could hold the reader for minutes.

## Reader thread

- `spawn_reader()` starts a thread named `cd-reader` and returns a `DiscHandle` straight away. It does not look at the drive: the first `reload()` (the frontend's first `get_toc`) does. So a slow or stuck drive can't hold up the app's start. Until then `current_toc()` is "disc has not been read yet".
- All requests go through that one thread, so a read and a reload never overlap.
- The drive is only held open while in use, because an open handle stops the OS ejecting the disc (macOS reports it as in use). `cd-da-reader` opens `/dev/rdiskN` read-only without an exclusive lock, but the open file descriptor is still enough to block an eject.
  - A TOC check (`reload()`) releases the drive straight after reading.
  - A read opens the drive if needed and keeps it open until `ReaderTimings::idle_close` (10 s) after the last request. Playback reads a 5 s chunk about every 5 s, so the whole run shares one open and the speed request is sent once. Reopening before each chunk resent it every time, which can make a drive pause or drop its cache. The drive is then released.
  - A failed read also releases the drive.
  - When a read has to open the drive again, the TOC must match the one already known. If it does not, the read fails with "the disc changed" instead of reading sector numbers from another disc.
- `DiscHandle::read_sectors()` queues a read and blocks until it is done, or until the watchdog fires. It is cheap to clone.
- Watchdog: every request waits at most `ReaderTimings::watchdog` (45 s) for the reader thread. If that runs out, the request fails with "the drive stopped responding", `current_toc()` is set to that error, and a new reader thread takes over the queue. The stuck thread can't be stopped while it is inside a drive call, but it exits once that call returns, because its queue is gone. Callers stuck on the same thread replace it only once (`ReaderLink::generation`). Logged as `[cd-reader] watchdog: ...`.
- A panic inside a request (in the drive code) fails that request with "the drive reader failed: ...". The thread carries on and opens the drive again for the next one.
- `DiscHandle::reload()` opens the drive, reads the TOC and releases the drive, so a swapped or ejected disc is noticed. It drops any open source before opening, because two handles on one drive can conflict.
- `DiscHandle::current_toc()` returns the TOC from the last open, or the reason there is no disc. It does not touch the drive or wait for reads.
- `DiscHandle::read_cd_text()` queues a raw CD-Text read for the known disc (`get_cd_text`, [cd-text.md](cd-text.md)). Like a read, it opens the drive if needed and is refused with "the disc changed" for another disc. A failure keeps the drive open, since it usually just means the disc has no CD-Text.
- `DiscHandle::release()` closes the drive straight away, queued behind any read. `eject_disc` calls it before ejecting ([eject.md](eject.md)). The next read opens the drive again.
- Having no disc is not a failure. The handle still works: reads return "no disc", `current_toc()` returns the error, and a later `reload()` can find a disc.

## `get_toc` command

- `invoke("get_toc")` re-opens the drive and returns the `Toc` of the disc in it now, or the error string (for example no drive or no disc).
- It touches the drive on every call, so the frontend must not call it during playback. The JS [DiscWatcher](disc-watcher.md) calls it, only while idle.
- It is an `async` command that runs the blocking reload with `spawn_blocking`, so the main thread is never blocked.

## `cd-track` protocol

- URL: `cd-track://localhost/track/{n}?start={sector}&count={sectors}`.
- `start` is relative to the track's first sector. It defaults to 0.
- `count` defaults to `MAX_CHUNK_SECTORS`.
- `count` is capped at `MAX_CHUNK_SECTORS` (375 sectors, 5 s, 882,000 bytes) and clamped to the track end.
- Success: 200, `application/octet-stream`, raw PCM, no audio header. `X-Unreadable-Sectors` is the number of sectors in the chunk that were unreadable and sent as silence (0 when the read was clean).
- Errors: 400 (bad URL), 404 (unknown or data track, or `start` past the end), 500 (read failed, see Error handling), 503 (no disc; the body is the reason).
- Every response sends `Access-Control-Allow-Origin: *`. Successful ones also send `Access-Control-Expose-Headers` for `X-Unreadable-Sectors`.
- Each request is handled on its own thread, so the UI is never blocked. A panic in the handler is answered with a 500 ("internal error: ..."), so the page's fetch always gets an answer.
- On Windows and Android Tauri serves the scheme as `http://cd-track.localhost/...`. The frontend does not hardcode either form: `cdTrackBaseUrl()` ([cd-player.md](cd-player.md)) asks Tauri for the platform prefix. The Rust handler sees the same path and query on every platform. Windows is not tested.

## Tests

- `cargo test` in `src-tauri` covers URL parsing and range clamping in `protocol.rs`, and `read_salvaging()` in `disc/mod.rs`.
- `disc/fake.rs` (tests only) has `FakeDisc`, an in-memory `SectorSource` with a fixed TOC and configurable bad sectors. `spawn_reader_with()` starts the real reader thread on it, so tests cover the reader thread and `protocol::respond()` end to end without a drive: clean chunks, unreadable sectors sent as silence with the `X-Unreadable-Sectors` header, and the 400, 404, 500 and 503 responses.
- `SectorSource` is the trait `Disc` and `FakeDisc` implement. `spawn_reader()` uses the real `Disc`.
- `FakeDrive` (tests only) is a drive with a tray: `insert()` and `eject()` change the disc, and `open_sessions()` counts how many opened handles are alive, like open file descriptors. `spawn_reader_with(open, timings)` takes `drive.open()` and `ReaderTimings` (short ones in tests). `stall_reads(duration)` makes every read block first, and `panic_on_reads(true)` makes them panic.
- Hang tests: the reader starts without touching the drive, a stuck read is failed by the watchdog and a new reader serves the next request, callers stuck on one reader replace it once, a panic fails one request only, and `read_salvaging()` stops at its deadline.
- Reload and release tests: a new disc is picked up, an ejected disc gives "no disc" and a 503, a returning disc recovers, the drive is released after a TOC check and after the idle time, a swapped disc is refused with "the disc changed", and an ejected disc fails the next read.
- `get_toc` and `lib.rs` use Tauri types and are not covered by `cargo test`.
- Real drive reads (speed, OS errors, how a damaged disc behaves) are tested by hand: the "Test read" button on the page shows bytes and time for the first chunk of a track.

## Limits

- No push notification of insert or eject. The frontend polls `get_toc`, see [disc-watcher.md](disc-watcher.md).
- Only the first drive with an audio CD is used. There is no drive selection.
- No re-read and compare (no verification of audio the drive reports as read fine), and no interpolation over unreadable sectors: they are silent.
- CD-Text is returned raw and parsed in JS ([cd-text.md](cd-text.md)).
- The first read after idle can take a few seconds while the drive spins up.
- Each open sends the 4x request again, so the drive may re-spin when playback resumes after more than 10 s idle.
- Linux: the speed request opens `/dev/srN` read-write. A user without write access to the drive gets no 4x; playback still works.
- During playback the drive stays open, and for up to 10 s after the last read, so an eject from outside the app (Finder, the drive's button) can be refused for that long. The app's own eject releases the drive first. While paused, the disc watcher's `get_toc` poll also releases it. If it succeeds, the next read fails and playback stops.
- That an open handle blocks eject on macOS is the expected cause, not confirmed on hardware. Check by ejecting while idle.
