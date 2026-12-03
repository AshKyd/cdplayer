//! Reads and sets how fast the optical drive reads a mounted disc. See `devdocs/drive-speed.md`.
//!
//! Thin on purpose: these only talk to the drive. When to slow down, how slow, and when to speed back up are
//! decided in JS (`DriveSpeedController`).

use serde::{Deserialize, Serialize};

#[cfg(any(target_os = "linux", windows, test))]
mod mmc;

#[cfg(any(target_os = "macos", test))]
mod macos;

#[cfg(target_os = "linux")]
mod linux;

#[cfg(windows)]
mod windows;

// The SCSI transport is shared with `disc::cd_text`, which sends its own command to the drive.
#[cfg(any(target_os = "linux", windows))]
pub(crate) use mmc::{Scsi, Transfer};
#[cfg(target_os = "linux")]
pub(crate) use linux::open_drive as open_scsi_drive;
#[cfg(windows)]
pub(crate) use windows::open_drive as open_scsi_drive;

/// The kind of disc in the drive. Each has its own 1x rate, and macOS its own speed ioctls.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OpticalMedia {
    Cd,
    Dvd,
    Bd,
}

/// What the drive says its read speed is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct DriveSpeed {
    pub media: OpticalMedia,
    /// KB/s. 65535 when the drive picks (its fastest).
    pub kb_per_second: u16,
    /// True when read back from the drive. False when the drive wouldn't say, so this is only what was asked for.
    pub verified: bool,
}

/// The media in `device` and its current read speed. Blocks on the drive, so call off the main thread.
pub fn get_drive_speed(device: &str) -> Result<DriveSpeed, String> {
    let started = std::time::Instant::now();
    let result = platform_get_drive_speed(device);
    log::debug!("[drive-speed] get {device} -> {result:?} in {} ms", started.elapsed().as_millis());
    result
}

/// Asks `device` to read `media` at `kb_per_second`, then reads back what the drive took. Blocks on the drive.
pub fn set_drive_speed(device: &str, media: OpticalMedia, kb_per_second: u16) -> Result<DriveSpeed, String> {
    let started = std::time::Instant::now();
    let result = platform_set_drive_speed(device, media, kb_per_second);
    // The time matters: a speed change makes the drive re-spin, which shows up here.
    log::debug!(
        "[drive-speed] set {device} {media:?} {kb_per_second} KB/s -> {result:?} in {} ms",
        started.elapsed().as_millis()
    );
    result
}

// ---- Per platform ----

fn platform_get_drive_speed(device: &str) -> Result<DriveSpeed, String> {
    #[cfg(target_os = "macos")]
    return macos::get_drive_speed(device);
    #[cfg(target_os = "linux")]
    return linux::get_drive_speed(device);
    #[cfg(windows)]
    return windows::get_drive_speed(device);
    #[allow(unreachable_code)]
    Err(unsupported(device))
}

fn platform_set_drive_speed(device: &str, media: OpticalMedia, kb_per_second: u16) -> Result<DriveSpeed, String> {
    #[cfg(target_os = "macos")]
    return macos::set_drive_speed(device, media, kb_per_second);
    #[cfg(target_os = "linux")]
    return linux::set_drive_speed(device, media, kb_per_second);
    #[cfg(windows)]
    return windows::set_drive_speed(device, media, kb_per_second);
    #[allow(unreachable_code)]
    {
        let _ = (media, kb_per_second);
        Err(unsupported(device))
    }
}

#[allow(dead_code)]
fn unsupported(device: &str) -> String {
    format!("drive speed is not supported on this platform ({device})")
}
