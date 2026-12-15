//! Reads a disc's CD-Text as raw bytes: the drive's reply to READ TOC/PMA/ATIP in format 5. See `devdocs/cd-text.md`.
//!
//! Thin on purpose: the packs in the reply are parsed in JS (`$lib/metadata/cdText`). `cd-da-reader` doesn't read
//! CD-Text, so this sends the command itself, on a second handle to the drive the reader has open:
//!
//! - macOS: IOKit's `DKIOCCDREADTOC` ioctl with `kCDTOCFormatTEXT`, on the raw device. Works while the disc is mounted.
//! - Linux and Windows: the READ TOC command through the SCSI transports in `volumes::drive_speed`.
//!
//! The reply is read in two steps, header first for its length, since some drives refuse a longer allocation
//! length than they have data for. Untested on Linux drives; works on one Windows drive.

use std::time::Instant;

/// The reply's header: its length (2 bytes, not counting themselves), then 2 reserved bytes.
const HEADER_BYTES: usize = 4;

/// Bytes in one CD-Text pack, for the log.
const PACK_BYTES: usize = 18;

/// The disc's raw CD-Text reply, header included. Empty when the drive says the disc has none. Blocks on the drive.
pub fn read_cd_text(drive_path: &str) -> Result<Vec<u8>, String> {
    let started = Instant::now();
    let result = read_in_two_steps(|allocation_length| platform_read(drive_path, allocation_length));
    match &result {
        Ok(reply) => log::debug!(
            "[cd-text] {drive_path}: {} bytes, {} packs in {} ms",
            reply.len(),
            reply.len().saturating_sub(HEADER_BYTES) / PACK_BYTES,
            started.elapsed().as_millis()
        ),
        // Common: most pressed discs have no CD-Text, and many drives answer that with an error.
        Err(error) => log::debug!("[cd-text] {drive_path}: {error} after {} ms", started.elapsed().as_millis()),
    }
    result
}

// ---- Shared by every platform ----

/// The full reply's length, from its header.
fn reply_length(header: &[u8]) -> usize {
    usize::from(u16::from_be_bytes([header[0], header[1]])) + 2
}

/// Reads the header, then the whole reply. `read(allocation_length)` returns up to that many bytes of the reply.
/// The result is cut to the length the header gives, since a pass-through transport doesn't say how much arrived.
fn read_in_two_steps(read: impl Fn(u16) -> Result<Vec<u8>, String>) -> Result<Vec<u8>, String> {
    let header = read(HEADER_BYTES as u16)?;
    if header.len() < HEADER_BYTES {
        return Err(format!("the drive's CD-Text header is {} bytes", header.len()));
    }
    let length = reply_length(&header);
    if length <= HEADER_BYTES {
        return Ok(Vec::new());
    }
    let mut reply = read(u16::try_from(length).unwrap_or(u16::MAX))?;
    reply.truncate(reply_length(&reply).min(reply.len()));
    Ok(reply)
}

/// READ TOC/PMA/ATIP (0x43), format 5 (CD-Text), asking for up to `allocation_length` bytes.
#[cfg_attr(not(any(target_os = "linux", windows)), allow(dead_code))]
fn read_cd_text_command(allocation_length: u16) -> [u8; 10] {
    let [high, low] = allocation_length.to_be_bytes();
    [0x43, 0, 0x05, 0, 0, 0, 0, high, low, 0]
}

// ---- Per platform ----

fn platform_read(drive_path: &str, allocation_length: u16) -> Result<Vec<u8>, String> {
    #[cfg(target_os = "macos")]
    return macos::read(drive_path, allocation_length);
    #[cfg(any(target_os = "linux", windows))]
    return read_through_scsi(drive_path, allocation_length);
    #[allow(unreachable_code)]
    {
        let _ = allocation_length;
        Err(format!("CD-Text is not supported on this platform ({drive_path})"))
    }
}

/// Linux and Windows: the drive-speed module's transport, which checks the path is a drive (`/dev/srN`, `\\.\X:`).
#[cfg(any(target_os = "linux", windows))]
fn read_through_scsi(drive_path: &str, allocation_length: u16) -> Result<Vec<u8>, String> {
    use crate::volumes::drive_speed::{Scsi, Transfer, open_scsi_drive};
    let drive = open_scsi_drive(drive_path)?;
    let mut reply = vec![0u8; usize::from(allocation_length)];
    drive
        .execute(&read_cd_text_command(allocation_length), Transfer::FromDrive(&mut reply))
        .map_err(|error| format!("READ TOC (CD-Text) failed: {error}"))?;
    Ok(reply)
}

/// The pure parts are built on every OS so their tests run anywhere.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod macos {
    /// `kCDTOCFormatTEXT` from `IOCDTypes.h`.
    const FORMAT_TEXT: u8 = 0x05;

    /// `dk_cd_read_toc_t` from `IOCDMediaBSDClient.h`, 64-bit layout.
    #[repr(C)]
    struct ReadTocRequest {
        format: u8,
        format_as_time: u8,
        reserved0016: [u8; 5],
        /// A union of session and track number; unused for CD-Text.
        address: u8,
        reserved0064: [u8; 6],
        /// The buffer's size going in, the reply's length coming back.
        buffer_length: u16,
        buffer: *mut std::ffi::c_void,
    }

    /// `_IOWR('d', 100, dk_cd_read_toc_t)`.
    const DKIOCCDREADTOC: u32 =
        0xC000_0000 | ((size_of::<ReadTocRequest>() as u32 & 0x1FFF) << 16) | ((b'd' as u32) << 8) | 100;

    /// `disk6`, `/dev/disk6` or `rdisk6` becomes `/dev/rdisk6`. Anything else is refused.
    fn raw_device_path(drive_path: &str) -> Result<String, String> {
        let name = drive_path.strip_prefix("/dev/").unwrap_or(drive_path);
        name.strip_prefix("rdisk")
            .or_else(|| name.strip_prefix("disk"))
            .filter(|rest| !rest.is_empty() && rest.chars().all(|character| character.is_ascii_alphanumeric()))
            .map(|rest| format!("/dev/rdisk{rest}"))
            .ok_or_else(|| format!("not a disk device: {drive_path}"))
    }

    #[cfg(target_os = "macos")]
    pub fn read(drive_path: &str, allocation_length: u16) -> Result<Vec<u8>, String> {
        use std::os::{fd::AsRawFd, unix::fs::OpenOptionsExt};
        let path = raw_device_path(drive_path)?;
        // Read-only, like `cd-da-reader`'s own handle: a writable open of an optical drive needs it to itself.
        let drive = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(&path)
            .map_err(|error| format!("can't open {path}: {error}"))?;
        let mut reply = vec![0u8; usize::from(allocation_length)];
        let mut request = ReadTocRequest {
            format: FORMAT_TEXT,
            format_as_time: 0,
            reserved0016: [0; 5],
            address: 0,
            reserved0064: [0; 6],
            buffer_length: allocation_length,
            buffer: reply.as_mut_ptr().cast(),
        };
        if unsafe { libc::ioctl(drive.as_raw_fd(), DKIOCCDREADTOC as libc::c_ulong, &mut request) } < 0 {
            return Err(format!("DKIOCCDREADTOC (CD-Text) on {path} failed: {}", std::io::Error::last_os_error()));
        }
        reply.truncate(usize::from(request.buffer_length));
        Ok(reply)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn request_matches_the_sdk_header() {
            assert_eq!(size_of::<ReadTocRequest>(), 24);
            assert_eq!(std::mem::offset_of!(ReadTocRequest, buffer_length), 14);
            assert_eq!(DKIOCCDREADTOC, 0xC018_6464);
        }

        #[test]
        fn opens_only_whole_disk_devices_raw() {
            assert_eq!(raw_device_path("disk6").unwrap(), "/dev/rdisk6");
            assert_eq!(raw_device_path("/dev/disk6").unwrap(), "/dev/rdisk6");
            assert_eq!(raw_device_path("/dev/rdisk6").unwrap(), "/dev/rdisk6");
            assert!(raw_device_path("disk").is_err());
            assert!(raw_device_path("/etc/passwd").is_err());
            assert!(raw_device_path("disk6/../../etc").is_err());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    /// A reply of `packs` packs, as a drive sends it: the length doesn't count its own 2 bytes.
    fn reply_with(packs: usize) -> Vec<u8> {
        let body = 2 + packs * PACK_BYTES;
        let mut reply = (body as u16).to_be_bytes().to_vec();
        reply.extend(vec![0xAB; body]);
        reply
    }

    #[test]
    fn reads_the_header_then_the_whole_reply() {
        let full = reply_with(3);
        let asked = RefCell::new(vec![]);
        let reply = read_in_two_steps(|length| {
            asked.borrow_mut().push(length);
            Ok(full[..usize::from(length).min(full.len())].to_vec())
        })
        .unwrap();
        assert_eq!(reply, full);
        assert_eq!(*asked.borrow(), [4, 4 + 3 * PACK_BYTES as u16]);
    }

    #[test]
    fn cuts_padding_a_transport_leaves_on_the_end() {
        let full = reply_with(1);
        let reply = read_in_two_steps(|length| {
            let mut padded = full.clone();
            padded.resize(usize::from(length) + 10, 0);
            Ok(padded)
        })
        .unwrap();
        assert_eq!(reply, full);
    }

    #[test]
    fn a_header_with_no_packs_is_no_cd_text() {
        assert_eq!(read_in_two_steps(|_| Ok(vec![0, 2, 0, 0])).unwrap(), Vec::<u8>::new());
    }

    #[test]
    fn a_refusal_or_short_header_is_an_error() {
        assert!(read_in_two_steps(|_| Err("sense key 0x5".into())).is_err());
        assert!(read_in_two_steps(|_| Ok(vec![0])).is_err());
    }

    #[test]
    fn command_asks_for_format_5_with_the_length() {
        assert_eq!(read_cd_text_command(0x1234), [0x43, 0, 0x05, 0, 0, 0, 0, 0x12, 0x34, 0]);
    }
}
