//! Windows: the MMC commands in `mmc` sent through SCSI pass-through (`IOCTL_SCSI_PASS_THROUGH_DIRECT`) on the
//! drive (`\\.\D:`). Not compiled or run here yet; untested on a real drive.

use super::{DriveSpeed, OpticalMedia, mmc};
use std::{
    mem::{offset_of, size_of},
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr,
};
use windows_sys::Win32::{
    Foundation::{GENERIC_READ, GENERIC_WRITE, INVALID_HANDLE_VALUE},
    Storage::FileSystem::{CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING},
    Storage::IscsiDisc::{
        IOCTL_SCSI_PASS_THROUGH_DIRECT, SCSI_IOCTL_DATA_IN, SCSI_IOCTL_DATA_OUT, SCSI_IOCTL_DATA_UNSPECIFIED,
        SCSI_PASS_THROUGH_DIRECT,
    },
    System::IO::DeviceIoControl,
};

/// The pass-through request with room for the drive's sense data straight after it.
#[repr(C)]
struct PassThroughWithSense {
    request: SCSI_PASS_THROUGH_DIRECT,
    sense: [u8; 32],
}

pub(crate) struct Drive(OwnedHandle);

impl mmc::Scsi for Drive {
    fn execute(&self, cdb: &[u8], transfer: mmc::Transfer) -> std::io::Result<()> {
        let (direction, data, length): (u32, *mut std::ffi::c_void, usize) = match transfer {
            mmc::Transfer::FromDrive(buffer) => (SCSI_IOCTL_DATA_IN as u32, buffer.as_mut_ptr().cast(), buffer.len()),
            mmc::Transfer::ToDrive(buffer) if buffer.is_empty() => {
                (SCSI_IOCTL_DATA_UNSPECIFIED as u32, ptr::null_mut(), 0)
            }
            // The driver only reads from an outgoing buffer, so casting away `const` is safe.
            mmc::Transfer::ToDrive(buffer) => (SCSI_IOCTL_DATA_OUT as u32, buffer.as_ptr() as *mut _, buffer.len()),
        };
        let mut wrapper: PassThroughWithSense = unsafe { std::mem::zeroed() };
        wrapper.request.Length = size_of::<SCSI_PASS_THROUGH_DIRECT>() as u16;
        wrapper.request.CdbLength = cdb.len() as u8;
        wrapper.request.DataIn = direction as u8;
        // Whole seconds, at least 1.
        wrapper.request.TimeOutValue = crate::timings::DRIVE_TIMINGS.scsi_command_ms.div_ceil(1000).max(1);
        wrapper.request.DataTransferLength = length as u32;
        wrapper.request.DataBuffer = data;
        wrapper.request.SenseInfoLength = wrapper.sense.len() as u8;
        wrapper.request.SenseInfoOffset = offset_of!(PassThroughWithSense, sense) as u32;
        wrapper.request.Cdb[..cdb.len()].copy_from_slice(cdb);

        let mut bytes_returned = 0u32;
        let size = size_of::<PassThroughWithSense>() as u32;
        let wrapper_pointer = &mut wrapper as *mut PassThroughWithSense;
        let succeeded = unsafe {
            DeviceIoControl(
                self.0.as_raw_handle(),
                IOCTL_SCSI_PASS_THROUGH_DIRECT,
                wrapper_pointer.cast(),
                size,
                wrapper_pointer.cast(),
                size,
                &mut bytes_returned,
                ptr::null_mut(),
            )
        } != 0;
        if !succeeded {
            return Err(std::io::Error::last_os_error());
        }
        if wrapper.request.ScsiStatus != 0 {
            return Err(std::io::Error::other(format!(
                "SCSI status {:#04x}, sense key {:#x}",
                wrapper.request.ScsiStatus,
                wrapper.sense[2] & 0x0F
            )));
        }
        Ok(())
    }
}

/// Only `\\.\X:`, since the page passes the path. Also used by `disc::cd_text`.
pub(crate) fn open_drive(device: &str) -> Result<Drive, String> {
    let letter = device.strip_prefix(r"\\.\").and_then(|rest| rest.strip_suffix(':'));
    if !letter.is_some_and(|letter| letter.len() == 1 && letter.chars().all(|character| character.is_ascii_alphabetic())) {
        return Err(format!("not a drive: {device}"));
    }
    let wide: Vec<u16> = device.encode_utf16().chain(Some(0)).collect();
    let handle = unsafe {
        CreateFileW(
            wide.as_ptr(),
            GENERIC_READ | GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            ptr::null(),
            OPEN_EXISTING,
            FILE_ATTRIBUTE_NORMAL,
            ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return Err(format!("can't open {device}: {}", std::io::Error::last_os_error()));
    }
    Ok(Drive(unsafe { OwnedHandle::from_raw_handle(handle) }))
}

pub fn get_drive_speed(device: &str) -> Result<DriveSpeed, String> {
    mmc::get_drive_speed(&open_drive(device)?)
}

pub fn set_drive_speed(device: &str, media: OpticalMedia, kb_per_second: u16) -> Result<DriveSpeed, String> {
    mmc::set_drive_speed(&open_drive(device)?, media, kb_per_second)
}
