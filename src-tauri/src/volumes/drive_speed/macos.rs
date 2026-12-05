//! macOS: IOKit's `DKIOC{CD,DVD,BD}{GET,SET}SPEED` ioctls on the raw disk device. They work while the disc is
//! mounted and need no special rights. SCSI pass-through would need exclusive access, so the disc unmounted.
//! Only the ioctl matching the inserted media is accepted, so trying each one in turn also tells us the media.
//! The pure parts are built on every OS so their tests run anywhere.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use super::OpticalMedia;
#[cfg(target_os = "macos")]
use super::DriveSpeed;

// ---- ioctl numbers ----

/// `_IOC_OUT` and `_IOC_IN` from `<sys/ioccom.h>`.
const IOC_OUT: u32 = 0x4000_0000;
const IOC_IN: u32 = 0x8000_0000;

/// `_IOR('d', number, uint16_t)` (get) or `_IOW('d', number, uint16_t)` (set).
const fn uint16_ioctl(direction: u32, number: u8) -> u32 {
    direction | ((size_of::<u16>() as u32) << 16) | ((b'd' as u32) << 8) | number as u32
}

/// The (get, set) ioctls for `media`, from `IO{CD,DVD,BD}MediaBSDClient.h`. Speeds are in KB/s.
const fn speed_ioctls(media: OpticalMedia) -> (u32, u32) {
    let number = match media {
        OpticalMedia::Cd => 99,
        OpticalMedia::Dvd => 131,
        OpticalMedia::Bd => 163,
    };
    (uint16_ioctl(IOC_OUT, number), uint16_ioctl(IOC_IN, number))
}

/// The order media is tried in when the drive hasn't said which it holds.
const MEDIA_ORDER: [OpticalMedia; 3] = [OpticalMedia::Cd, OpticalMedia::Dvd, OpticalMedia::Bd];

// ---- Device path ----

/// `/dev/disk4` (or a slice such as `/dev/disk4s0`) becomes `/dev/rdisk4`, the whole raw disk. Anything else is
/// refused, since the page passes the path.
///
/// A data disc (MP3 CD) is mounted from a slice, but macOS only hands the console user the whole-disk node: the
/// slice node is root-only, so opening it fails with "Permission denied". The speed is a drive setting, so the
/// whole disk is the right node anyway.
fn raw_device_path(device: &str) -> Result<String, String> {
    let disk_number = device
        .strip_prefix("/dev/disk")
        .filter(|rest| !rest.is_empty() && rest.chars().all(|character| character.is_ascii_alphanumeric()))
        .and_then(|rest| rest.split('s').next())
        .filter(|number| !number.is_empty() && number.chars().all(|character| character.is_ascii_digit()))
        .ok_or_else(|| format!("not a disk device: {device}"))?;
    Ok(format!("/dev/rdisk{disk_number}"))
}

// ---- Drive calls ----

#[cfg(target_os = "macos")]
fn open_drive(device: &str) -> Result<std::fs::File, String> {
    let path = raw_device_path(device)?;
    std::fs::File::open(&path).map_err(|error| format!("can't open {path}: {error}"))
}

#[cfg(target_os = "macos")]
fn read_speed(drive: &std::fs::File, media: OpticalMedia) -> std::io::Result<u16> {
    use std::os::fd::AsRawFd;
    let mut speed: u16 = 0;
    let (get, _) = speed_ioctls(media);
    let result = unsafe { libc::ioctl(drive.as_raw_fd(), get as libc::c_ulong, &mut speed) };
    if result < 0 { Err(std::io::Error::last_os_error()) } else { Ok(speed) }
}

#[cfg(target_os = "macos")]
pub fn get_drive_speed(device: &str) -> Result<DriveSpeed, String> {
    let drive = open_drive(device)?;
    MEDIA_ORDER
        .into_iter()
        .find_map(|media| match read_speed(&drive, media) {
            Ok(kb_per_second) => Some(DriveSpeed { media, kb_per_second, verified: true }),
            // Expected for every media but the inserted one; logged so a drive that answers none can be told apart.
            Err(error) => {
                log::debug!("[drive-speed] {media:?} speed ioctl on {device}: {error}");
                None
            }
        })
        .ok_or_else(|| format!("{device} doesn't report a read speed (no CD, DVD or Blu-ray in it?)"))
}

#[cfg(target_os = "macos")]
pub fn set_drive_speed(device: &str, media: OpticalMedia, kb_per_second: u16) -> Result<DriveSpeed, String> {
    use std::os::fd::AsRawFd;
    let drive = open_drive(device)?;
    let (_, set) = speed_ioctls(media);
    let result = unsafe { libc::ioctl(drive.as_raw_fd(), set as libc::c_ulong, &kb_per_second) };
    if result < 0 {
        return Err(format!("can't set the speed of {device}: {}", std::io::Error::last_os_error()));
    }
    // The drive may round the speed or ignore it, so what it reports now is the answer, not what was asked.
    let kb_per_second = read_speed(&drive, media).map_err(|error| format!("can't read the speed of {device}: {error}"))?;
    Ok(DriveSpeed { media, kb_per_second, verified: true })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ioctl_numbers_match_the_sdk_headers() {
        assert_eq!(speed_ioctls(OpticalMedia::Cd), (0x4002_6463, 0x8002_6463));
        assert_eq!(speed_ioctls(OpticalMedia::Dvd), (0x4002_6483, 0x8002_6483));
        assert_eq!(speed_ioctls(OpticalMedia::Bd), (0x4002_64A3, 0x8002_64A3));
    }

    #[test]
    fn opens_only_whole_disk_devices_raw() {
        assert_eq!(raw_device_path("/dev/disk4").unwrap(), "/dev/rdisk4");
        assert_eq!(raw_device_path("/dev/disk4s0").unwrap(), "/dev/rdisk4");
        assert_eq!(raw_device_path("/dev/disk12s1").unwrap(), "/dev/rdisk12");
        assert!(raw_device_path("/dev/disk").is_err());
        assert!(raw_device_path("/dev/diskx").is_err());
        assert!(raw_device_path("/etc/passwd").is_err());
        assert!(raw_device_path("/dev/disk4/../../etc").is_err());
    }
}
