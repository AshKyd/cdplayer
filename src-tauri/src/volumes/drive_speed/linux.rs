//! Linux: the MMC commands in `mmc` sent through `SG_IO` on the drive (`/dev/srN`). The kernel's own
//! `CDROM_SELECT_SPEED` only sends SET CD SPEED, which DVD drives often ignore, so it isn't used.
//! Untested on a real drive.

use super::{DriveSpeed, OpticalMedia, mmc};
use std::{fs::File, os::fd::AsRawFd, os::unix::fs::OpenOptionsExt};

// ---- SG_IO ----

const SG_IO: libc::c_ulong = 0x2285;
const SG_DXFER_NONE: i32 = -1;
const SG_DXFER_TO_DEV: i32 = -2;
const SG_DXFER_FROM_DEV: i32 = -3;
const SG_INFO_CHECK: u32 = 0x1;

/// `sg_io_hdr_t` from `<scsi/sg.h>`.
#[repr(C)]
struct SgIoHeader {
    interface_id: i32,
    dxfer_direction: i32,
    cmd_len: u8,
    mx_sb_len: u8,
    iovec_count: u16,
    dxfer_len: u32,
    dxferp: *mut libc::c_void,
    cmdp: *const u8,
    sbp: *mut u8,
    timeout: u32,
    flags: u32,
    pack_id: i32,
    usr_ptr: *mut libc::c_void,
    status: u8,
    masked_status: u8,
    msg_status: u8,
    sb_len_wr: u8,
    host_status: u16,
    driver_status: u16,
    resid: i32,
    duration: u32,
    info: u32,
}

pub(crate) struct Drive(File);

impl mmc::Scsi for Drive {
    fn execute(&self, cdb: &[u8], transfer: mmc::Transfer) -> std::io::Result<()> {
        let mut sense = [0u8; 32];
        let (direction, data, length): (i32, *mut libc::c_void, usize) = match transfer {
            mmc::Transfer::FromDrive(buffer) => (SG_DXFER_FROM_DEV, buffer.as_mut_ptr().cast(), buffer.len()),
            mmc::Transfer::ToDrive(buffer) if buffer.is_empty() => (SG_DXFER_NONE, std::ptr::null_mut(), 0),
            // The kernel only reads from a to-device buffer, so casting away `const` is safe.
            mmc::Transfer::ToDrive(buffer) => (SG_DXFER_TO_DEV, buffer.as_ptr() as *mut libc::c_void, buffer.len()),
        };
        let mut header = SgIoHeader {
            interface_id: 'S' as i32,
            dxfer_direction: direction,
            cmd_len: cdb.len() as u8,
            mx_sb_len: sense.len() as u8,
            iovec_count: 0,
            dxfer_len: length as u32,
            dxferp: data,
            cmdp: cdb.as_ptr(),
            sbp: sense.as_mut_ptr(),
            timeout: crate::timings::DRIVE_TIMINGS.scsi_command_ms,
            flags: 0,
            pack_id: 0,
            usr_ptr: std::ptr::null_mut(),
            status: 0,
            masked_status: 0,
            msg_status: 0,
            sb_len_wr: 0,
            host_status: 0,
            driver_status: 0,
            resid: 0,
            duration: 0,
            info: 0,
        };
        if unsafe { libc::ioctl(self.0.as_raw_fd(), SG_IO, &mut header) } < 0 {
            return Err(std::io::Error::last_os_error());
        }
        if header.info & SG_INFO_CHECK != 0 || header.status != 0 {
            return Err(std::io::Error::other(format!("SCSI status {:#04x}, sense key {:#x}", header.status, sense[2] & 0x0F)));
        }
        Ok(())
    }
}

// ---- Opening the drive ----

/// Only `/dev/srN`, since the page passes the path. Opened read-write: the kernel only lets the speed commands
/// through on a writable open (a user in the `cdrom` group can). Non-blocking, so it opens with the tray open.
/// Also used by `disc::cd_text`.
pub(crate) fn open_drive(device: &str) -> Result<Drive, String> {
    let is_drive = device.strip_prefix("/dev/sr").is_some_and(|number| {
        !number.is_empty() && number.chars().all(|character| character.is_ascii_digit())
    });
    if !is_drive {
        return Err(format!("not an optical drive: {device}"));
    }
    std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(device)
        .map(Drive)
        .map_err(|error| format!("can't open {device}: {error}"))
}

pub fn get_drive_speed(device: &str) -> Result<DriveSpeed, String> {
    mmc::get_drive_speed(&open_drive(device)?)
}

pub fn set_drive_speed(device: &str, media: OpticalMedia, kb_per_second: u16) -> Result<DriveSpeed, String> {
    mmc::set_drive_speed(&open_drive(device)?, media, kb_per_second)
}
