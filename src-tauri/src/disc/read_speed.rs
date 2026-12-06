//! The read speed asked of an audio CD's drive. See `devdocs/cd-bridge.md`.
//!
//! Asked once per open, through `volumes::drive_speed`, rather than by `cd-da-reader` before every read. The crate
//! fails the whole read when the drive refuses a speed request, so a drive that won't take one couldn't play at
//! all. Re-sending the request before every chunk also makes some drives pause or drop their cache.
//!
//! The decisions are kept pure (`ReadSpeedState`) so they are tested without a drive.

use super::SECTORS_PER_SECOND;
use crate::volumes::drive_speed::{self, OpticalMedia};
use std::{
    collections::HashSet,
    sync::{LazyLock, Mutex},
    time::Duration,
};

/// 4x (4 × 176.4 KB/s). Playback only needs 1x; 4x still fills the prebuffer after a seek in about a second,
/// without the noise of full speed. 4x is the slowest most drives take.
pub const PLAYBACK_KB_PER_SECOND: u16 = 706;

/// MMC's "drive decides": the drive's own speed, usually its fastest.
pub const DRIVE_DECIDES_KB_PER_SECOND: u16 = 0xFFFF;

/// A clean read slower than this many times real time means the slowed drive can't keep the prebuffer full
/// (it rounded the request down too far, or reads slowly at low speed), so it gets its own speed back.
const MIN_PLAYBACK_MULTIPLE: u32 = 2;

/// Reads shorter than this (1 s of audio) aren't judged: the seek before them takes about the same time
/// whatever the speed, so it would look too slow.
const MIN_SECTORS_TO_JUDGE: u32 = SECTORS_PER_SECOND;

/// Drives found too slow at the playback speed this run. The drive is released when idle and opened again for the
/// next read, so without this every resume would slow it again and stall once more.
static TOO_SLOW_DRIVES: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

/// What has been asked of the drive since it was opened.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ReadSpeedState {
    /// Nothing yet: the first read asks for `PLAYBACK_KB_PER_SECOND`.
    NotAsked,
    /// Asked for the playback speed; `clean_reads` counts the clean reads since.
    Slowed { clean_reads: u32 },
    /// Left at the drive's own speed: it was too slow when slowed.
    LeftToDrive,
}

impl ReadSpeedState {
    /// The starting state for a newly opened drive.
    pub fn for_drive(drive_path: &str) -> Self {
        let is_too_slow = TOO_SLOW_DRIVES.lock().is_ok_and(|drives| drives.contains(drive_path));
        if is_too_slow { Self::LeftToDrive } else { Self::NotAsked }
    }

    /// Before a read: the next state, and the speed to ask for first, if any.
    pub fn before_read(self) -> (Self, Option<u16>) {
        match self {
            Self::NotAsked => (Self::Slowed { clean_reads: 0 }, Some(PLAYBACK_KB_PER_SECOND)),
            other => (other, None),
        }
    }

    /// After a read with no unreadable sectors (retries around a scratch are slow for other reasons): the next
    /// state, and the speed to ask for now, if any. The first clean read after slowing isn't judged, since it
    /// includes the drive spinning up or down to the new speed.
    pub fn after_clean_read(self, sector_count: u32, elapsed: Duration) -> (Self, Option<u16>) {
        let Self::Slowed { clean_reads } = self else { return (self, None) };
        if clean_reads == 0 || !is_too_slow(sector_count, elapsed) {
            return (Self::Slowed { clean_reads: clean_reads + 1 }, None);
        }
        (Self::LeftToDrive, Some(DRIVE_DECIDES_KB_PER_SECOND))
    }
}

/// Whether reading `sector_count` sectors took longer than `MIN_PLAYBACK_MULTIPLE` times faster than real time.
fn is_too_slow(sector_count: u32, elapsed: Duration) -> bool {
    let audio = Duration::from_secs_f64(f64::from(sector_count) / f64::from(SECTORS_PER_SECOND));
    sector_count >= MIN_SECTORS_TO_JUDGE && elapsed * MIN_PLAYBACK_MULTIPLE > audio
}

/// Remembers for this run that `drive_path` is too slow when slowed (see `TOO_SLOW_DRIVES`).
pub fn remember_too_slow(drive_path: &str) {
    if let Ok(mut drives) = TOO_SLOW_DRIVES.lock() {
        drives.insert(drive_path.to_string());
    }
}

/// The path `volumes::drive_speed` opens. The crate names a macOS drive by its BSD name (`disk6`); `/dev/srN` and
/// `\\.\X:` are used as they are.
fn speed_device_path(drive_path: &str) -> String {
    if drive_path.starts_with("disk") { format!("/dev/{drive_path}") } else { drive_path.to_string() }
}

/// Asks the drive to read at `kb_per_second`. A refusal is logged and ignored: the drive then reads at whatever
/// speed it already has, which still plays.
pub fn request(drive_path: &str, kb_per_second: u16) {
    // `drive_speed` logs the request, the speed read back and how long it took.
    if let Err(error) = drive_speed::set_drive_speed(&speed_device_path(drive_path), OpticalMedia::Cd, kb_per_second) {
        log::warn!("[cd-reader] {drive_path} refused a read speed of {kb_per_second} KB/s, reading at its own: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A full chunk: 5 s of audio.
    const CHUNK: u32 = 5 * SECTORS_PER_SECOND;

    #[test]
    fn asks_for_the_playback_speed_once_before_the_first_read() {
        let (state, speed) = ReadSpeedState::NotAsked.before_read();
        assert_eq!(speed, Some(PLAYBACK_KB_PER_SECOND));
        assert_eq!(state.before_read(), (state, None));
    }

    #[test]
    fn a_fast_enough_drive_stays_slowed() {
        let (state, _) = ReadSpeedState::NotAsked.before_read();
        // 5 s of audio in 1 s is 5x.
        let (state, speed) = state.after_clean_read(CHUNK, Duration::from_secs(1));
        assert_eq!(speed, None);
        let (state, speed) = state.after_clean_read(CHUNK, Duration::from_secs(1));
        assert_eq!((state, speed), (ReadSpeedState::Slowed { clean_reads: 2 }, None));
    }

    #[test]
    fn the_first_read_after_slowing_is_not_judged() {
        let (state, _) = ReadSpeedState::NotAsked.before_read();
        let (state, speed) = state.after_clean_read(CHUNK, Duration::from_secs(4));
        assert_eq!((state, speed), (ReadSpeedState::Slowed { clean_reads: 1 }, None));
    }

    #[test]
    fn a_drive_slower_than_2x_gets_its_own_speed_back_once() {
        let state = ReadSpeedState::Slowed { clean_reads: 1 };
        // 5 s of audio in 3 s is under 2x.
        let (state, speed) = state.after_clean_read(CHUNK, Duration::from_secs(3));
        assert_eq!((state, speed), (ReadSpeedState::LeftToDrive, Some(DRIVE_DECIDES_KB_PER_SECOND)));
        assert_eq!(state.after_clean_read(CHUNK, Duration::from_secs(3)), (state, None));
        assert_eq!(state.before_read(), (state, None));
    }

    #[test]
    fn short_reads_are_not_judged() {
        assert!(!is_too_slow(10, Duration::from_secs(1)));
        assert!(is_too_slow(SECTORS_PER_SECOND, Duration::from_millis(600)));
        assert!(!is_too_slow(SECTORS_PER_SECOND, Duration::from_millis(400)));
    }

    #[test]
    fn a_drive_found_too_slow_is_left_alone_on_its_next_open() {
        assert_eq!(ReadSpeedState::for_drive("test-drive-a"), ReadSpeedState::NotAsked);
        remember_too_slow("test-drive-a");
        assert_eq!(ReadSpeedState::for_drive("test-drive-a"), ReadSpeedState::LeftToDrive);
        assert_eq!(ReadSpeedState::for_drive("test-drive-b"), ReadSpeedState::NotAsked);
    }

    #[test]
    fn macos_bsd_names_get_their_dev_path() {
        assert_eq!(speed_device_path("disk6"), "/dev/disk6");
        assert_eq!(speed_device_path("/dev/sr0"), "/dev/sr0");
        assert_eq!(speed_device_path(r"\\.\E:"), r"\\.\E:");
    }
}
