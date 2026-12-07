//! The drive time limits Rust enforces, read from `src/lib/drive/driveTimings.json`. JS reads the same file and
//! waits longer than each of these (`src/lib/drive/driveTimings.ts`), so Rust's clearer error usually arrives first.
//! See `devdocs/hang-protection.md`.

use serde::Deserialize;
use std::{sync::LazyLock, time::Duration};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DriveTimings {
    /// Longest one SCSI command to the drive may take (Linux `SG_IO`, Windows pass-through).
    /// macOS sends no SCSI commands of its own, so it never reads this; the field stays so the shared file parses.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub scsi_command_ms: u32,
    /// Time one CD chunk read may spend retrying bad sectors (`ReaderTimings::read_budget`).
    pub cd_read_budget_ms: u64,
    /// How long a caller waits for the CD reader thread before replacing it (`ReaderTimings::watchdog`).
    pub cd_reader_watchdog_ms: u64,
}

impl DriveTimings {
    pub fn cd_read_budget(&self) -> Duration {
        Duration::from_millis(self.cd_read_budget_ms)
    }

    pub fn cd_reader_watchdog(&self) -> Duration {
        Duration::from_millis(self.cd_reader_watchdog_ms)
    }
}

/// Built into the binary, so a bad file fails the tests below rather than a user's app.
pub static DRIVE_TIMINGS: LazyLock<DriveTimings> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../src/lib/drive/driveTimings.json")).expect("driveTimings.json is valid")
});

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shared_file_parses() {
        assert!(DRIVE_TIMINGS.scsi_command_ms > 0);
        // The watchdog must outlast a read that uses its whole budget.
        assert!(DRIVE_TIMINGS.cd_reader_watchdog() > DRIVE_TIMINGS.cd_read_budget());
    }
}
