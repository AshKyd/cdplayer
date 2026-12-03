//! The MMC (SCSI multimedia) commands for drive speed, shared by Linux (SG_IO) and Windows (SPTI). Each platform
//! only supplies a `Scsi` transport; building the commands and reading the replies happens here, so it is tested
//! with a fake drive on any OS. `disc::cd_text` sends READ TOC through the same `Scsi` transport.
//!
//! - GET CONFIGURATION (0x46): the current profile, which says whether a CD, DVD or Blu-ray is in.
//! - SET CD SPEED (0xBB): the speed for CDs.
//! - SET STREAMING (0xB6): the speed for DVDs and Blu-rays, which often ignore SET CD SPEED.
//! - GET PERFORMANCE (0xAC): the speed the drive will now read at, to check a change took.
#![cfg_attr(not(any(target_os = "linux", windows)), allow(dead_code))]

use super::{DriveSpeed, OpticalMedia};

/// The speed that asks the drive for its fastest (MMC's "drive decides"), as `MAX_DRIVE_SPEED` in JS sends it.
const MAX_SPEED: u16 = 0xFFFF;

/// Which way data moves for one command.
pub enum Transfer<'a> {
    FromDrive(&'a mut [u8]),
    ToDrive(&'a [u8]),
}

/// Sends one command to the drive. An error covers both the OS refusing and the drive's check condition.
pub trait Scsi {
    fn execute(&self, cdb: &[u8], transfer: Transfer) -> std::io::Result<()>;
}

// ---- Media ----

/// GET CONFIGURATION for the 8-byte header only, whose bytes 6–7 are the current profile.
const GET_CONFIGURATION: [u8; 10] = [0x46, 0x02, 0, 0, 0, 0, 0, 0, 8, 0];

/// MMC profile numbers: CD-ROM/R/RW, the DVD family (incl. DVD+R DL), BD-ROM/R/RE. HD DVD and anything else is `None`.
fn media_from_profile(profile: u16) -> Option<OpticalMedia> {
    match profile {
        0x08..=0x0A => Some(OpticalMedia::Cd),
        0x10..=0x2B => Some(OpticalMedia::Dvd),
        0x40..=0x43 => Some(OpticalMedia::Bd),
        _ => None,
    }
}

fn current_media(drive: &impl Scsi) -> Result<OpticalMedia, String> {
    let mut header = [0u8; 8];
    drive
        .execute(&GET_CONFIGURATION, Transfer::FromDrive(&mut header))
        .map_err(|error| format!("can't ask the drive what disc it has: {error}"))?;
    let profile = u16::from_be_bytes([header[6], header[7]]);
    log::debug!("[drive-speed] GET CONFIGURATION current profile {profile:#06x}");
    media_from_profile(profile).ok_or_else(|| format!("no CD, DVD or Blu-ray in the drive (profile {profile:#06x})"))
}

// ---- Setting the speed ----

/// SET CD SPEED: read speed in bytes 2–3 (KB/s), write speed left at the drive's maximum.
fn set_cd_speed_command(kb_per_second: u16) -> [u8; 12] {
    let [high, low] = kb_per_second.to_be_bytes();
    [0xBB, 0, high, low, 0xFF, 0xFF, 0, 0, 0, 0, 0, 0]
}

/// Bytes in one SET STREAMING performance descriptor.
const PERFORMANCE_DESCRIPTOR_LENGTH: u16 = 28;

/// SET STREAMING with one performance descriptor (type 0) to follow.
fn set_streaming_command() -> [u8; 12] {
    let [high, low] = PERFORMANCE_DESCRIPTOR_LENGTH.to_be_bytes();
    [0xB6, 0, 0, 0, 0, 0, 0, 0, 0, high, low, 0]
}

/// One performance descriptor for the whole disc: `kb_per_second` KB per 1000 ms, read and write. `MAX_SPEED`
/// sets the Restore Drive Defaults bit instead, which hands the speed back to the drive.
fn performance_descriptor(kb_per_second: u16) -> [u8; 28] {
    let mut descriptor = [0u8; 28];
    if kb_per_second == MAX_SPEED {
        descriptor[0] = 0x04;
        return descriptor;
    }
    let size = u32::from(kb_per_second).to_be_bytes();
    let one_second = 1000u32.to_be_bytes();
    // Start LBA 0 (bytes 4–7); end LBA as far as the disc goes (8–11).
    descriptor[8..12].copy_from_slice(&u32::MAX.to_be_bytes());
    descriptor[12..16].copy_from_slice(&size);
    descriptor[16..20].copy_from_slice(&one_second);
    descriptor[20..24].copy_from_slice(&size);
    descriptor[24..28].copy_from_slice(&one_second);
    descriptor
}

fn request_speed(drive: &impl Scsi, media: OpticalMedia, kb_per_second: u16) -> std::io::Result<()> {
    let (command, result) = match media {
        OpticalMedia::Cd => ("SET CD SPEED", drive.execute(&set_cd_speed_command(kb_per_second), Transfer::ToDrive(&[]))),
        OpticalMedia::Dvd | OpticalMedia::Bd => (
            "SET STREAMING",
            drive.execute(&set_streaming_command(), Transfer::ToDrive(&performance_descriptor(kb_per_second))),
        ),
    };
    log::debug!("[drive-speed] {command} {kb_per_second} KB/s for {media:?}: {result:?}");
    result
}

// ---- Reading the speed back ----

/// GET PERFORMANCE, performance data (type 0) for reading, nominal, one descriptor.
const GET_PERFORMANCE: [u8; 12] = [0xAC, 0x10, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0];

/// An 8-byte header, then one 16-byte descriptor: start LBA, start speed, end LBA, end speed (KB/s).
const PERFORMANCE_REPLY_LENGTH: usize = 24;

/// The faster of the descriptor's start and end speeds: on a CLV-style drive the outer edge is fastest.
fn speed_from_performance(reply: &[u8; PERFORMANCE_REPLY_LENGTH]) -> Option<u16> {
    let data_length = u32::from_be_bytes([reply[0], reply[1], reply[2], reply[3]]);
    // The length doesn't count its own 4 bytes; less than a header and one descriptor means no descriptor.
    if data_length < (PERFORMANCE_REPLY_LENGTH - 4) as u32 {
        return None;
    }
    let start = u32::from_be_bytes([reply[12], reply[13], reply[14], reply[15]]);
    let end = u32::from_be_bytes([reply[20], reply[21], reply[22], reply[23]]);
    let fastest = start.max(end);
    (fastest > 0).then(|| fastest.min(u32::from(MAX_SPEED)) as u16)
}

fn read_speed(drive: &impl Scsi) -> Option<u16> {
    let mut reply = [0u8; PERFORMANCE_REPLY_LENGTH];
    // Logged because an unverified speed changes how JS judges each rung (see `DriveSpeedController`).
    if let Err(error) = drive.execute(&GET_PERFORMANCE, Transfer::FromDrive(&mut reply)) {
        log::debug!("[drive-speed] GET PERFORMANCE failed: {error}");
        return None;
    }
    let speed = speed_from_performance(&reply);
    log::debug!("[drive-speed] GET PERFORMANCE reply {reply:02x?} gives {speed:?} KB/s");
    speed
}

// ---- What the platforms call ----

/// Not every drive answers GET PERFORMANCE; then the speed is `fallback` and marked unverified.
fn speed_report(drive: &impl Scsi, media: OpticalMedia, fallback: u16) -> DriveSpeed {
    match read_speed(drive) {
        Some(kb_per_second) => DriveSpeed { media, kb_per_second, verified: true },
        None => DriveSpeed { media, kb_per_second: fallback, verified: false },
    }
}

pub fn get_drive_speed(drive: &impl Scsi) -> Result<DriveSpeed, String> {
    let media = current_media(drive)?;
    Ok(speed_report(drive, media, MAX_SPEED))
}

pub fn set_drive_speed(drive: &impl Scsi, media: OpticalMedia, kb_per_second: u16) -> Result<DriveSpeed, String> {
    request_speed(drive, media, kb_per_second).map_err(|error| format!("the drive refused the speed: {error}"))?;
    Ok(speed_report(drive, media, kb_per_second))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    /// A drive that records each command and answers from canned replies.
    #[derive(Default)]
    struct FakeDrive {
        profile: u16,
        /// GET PERFORMANCE's speed; `None` makes it fail.
        performance: Option<u32>,
        commands: RefCell<Vec<(u8, Vec<u8>)>>,
    }

    impl Scsi for FakeDrive {
        fn execute(&self, cdb: &[u8], transfer: Transfer) -> std::io::Result<()> {
            let sent = match &transfer {
                Transfer::ToDrive(data) => data.to_vec(),
                Transfer::FromDrive(_) => vec![],
            };
            self.commands.borrow_mut().push((cdb[0], sent));
            let Transfer::FromDrive(reply) = transfer else { return Ok(()) };
            match cdb[0] {
                0x46 => reply[6..8].copy_from_slice(&self.profile.to_be_bytes()),
                0xAC => {
                    let speed = self.performance.ok_or(std::io::ErrorKind::Unsupported)?;
                    reply[0..4].copy_from_slice(&20u32.to_be_bytes());
                    reply[12..16].copy_from_slice(&(speed / 2).to_be_bytes());
                    reply[20..24].copy_from_slice(&speed.to_be_bytes());
                }
                _ => {}
            }
            Ok(())
        }
    }

    #[test]
    fn tells_media_apart_by_profile() {
        let dvd = FakeDrive { profile: 0x11, performance: Some(22160), ..Default::default() };
        assert_eq!(
            get_drive_speed(&dvd).unwrap(),
            DriveSpeed { media: OpticalMedia::Dvd, kb_per_second: 22160, verified: true }
        );
        let cd = FakeDrive { profile: 0x09, ..Default::default() };
        assert_eq!(get_drive_speed(&cd).unwrap().media, OpticalMedia::Cd);
        let bd = FakeDrive { profile: 0x41, ..Default::default() };
        assert_eq!(get_drive_speed(&bd).unwrap().media, OpticalMedia::Bd);
        assert!(get_drive_speed(&FakeDrive::default()).is_err());
    }

    #[test]
    fn cds_use_set_cd_speed() {
        let cd = FakeDrive { profile: 0x09, performance: Some(706), ..Default::default() };
        let speed = set_drive_speed(&cd, OpticalMedia::Cd, 706).unwrap();
        assert_eq!(speed, DriveSpeed { media: OpticalMedia::Cd, kb_per_second: 706, verified: true });
        assert_eq!(cd.commands.borrow()[0].0, 0xBB);
        assert_eq!(set_cd_speed_command(706)[2..4], [0x02, 0xC2]);
    }

    #[test]
    fn dvds_use_set_streaming_with_one_descriptor() {
        let dvd = FakeDrive { profile: 0x11, performance: None, ..Default::default() };
        let speed = set_drive_speed(&dvd, OpticalMedia::Dvd, 2770).unwrap();
        // GET PERFORMANCE failed, so the answer is what was asked for, unverified.
        assert_eq!(speed, DriveSpeed { media: OpticalMedia::Dvd, kb_per_second: 2770, verified: false });

        let (opcode, descriptor) = &dvd.commands.borrow()[0];
        assert_eq!(*opcode, 0xB6);
        assert_eq!(descriptor.len(), 28);
        assert_eq!(descriptor[0], 0);
        assert_eq!(descriptor[12..16], 2770u32.to_be_bytes());
        assert_eq!(descriptor[16..20], 1000u32.to_be_bytes());
        assert_eq!(set_streaming_command()[9..11], [0, 28]);
    }

    #[test]
    fn maximum_restores_the_drive_defaults() {
        let descriptor = performance_descriptor(MAX_SPEED);
        assert_eq!(descriptor[0], 0x04);
        assert!(descriptor[1..].iter().all(|byte| *byte == 0));
    }

    #[test]
    fn a_reply_without_a_descriptor_has_no_speed() {
        assert_eq!(speed_from_performance(&[0u8; PERFORMANCE_REPLY_LENGTH]), None);
    }
}
