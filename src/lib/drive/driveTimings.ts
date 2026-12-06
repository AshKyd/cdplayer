/**
 * The JS time limits on drive calls, worked out from the Rust ones in `driveTimings.json` (which Rust reads too, in
 * `src-tauri/src/timings.rs`). Each JS limit is longer than the Rust limit it wraps, so Rust's clearer error usually
 * arrives first and JS only catches a call Rust never answers. See `devdocs/hang-protection.md`.
 */
import rustTimings from "./driveTimings.json";

/** The limits Rust enforces itself. */
export const RUST_DRIVE_TIMINGS = rustTimings;

const { scsiCommandMs, cdReaderWatchdogMs } = rustTimings;

/**
 * Longest one `get_drive_speed` or `set_drive_speed` call may take: each is two SCSI commands (set or get the media,
 * then read the speed back), each limited to `scsiCommandMs`, plus time to open the drive.
 */
export const SPEED_CALL_TIMEOUT_MS = 2 * scsiCommandMs + 5_000;

/** Longest one CD chunk read may take. Rust's reader watchdog fails a stuck read before this. */
export const CHUNK_READ_TIMEOUT_MS = cdReaderWatchdogMs + 15_000;

/** Longest one TOC check may take. Rust's reader watchdog fails a stuck check before this. */
export const TOC_CHECK_TIMEOUT_MS = cdReaderWatchdogMs + 5_000;
