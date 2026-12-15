use crate::disc::{Toc, eject, reader::DiscHandle};
use crate::files::{self, FileRegistry, FileTag, OpenedFile};
use crate::snap_overlay;
use crate::volumes::drive_speed::{self, DriveSpeed, OpticalMedia};
use crate::volumes::optical::{self, OpticalVolume};
use tauri::{AppHandle, State};
use tauri_plugin_fs::FsExt;

/// The reader thread's handle. It keeps working with no disc in the drive; `get_toc` looks for one.
pub struct DiscState(pub DiscHandle);

/// Re-opens the drive and reads the table of contents of whichever disc is in it now.
/// The drive read blocks, so it runs off the async runtime's threads; the frontend polls this
/// to notice a swapped or ejected disc, and shouldn't call it during playback.
#[tauri::command]
pub async fn get_toc(state: State<'_, DiscState>) -> Result<Toc, String> {
    let disc = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || disc.reload())
        .await
        .map_err(|error| error.to_string())?
}

/// The raw CD-Text of the disc `get_toc` last found, as bytes (an `ArrayBuffer` in JS), parsed by
/// `$lib/metadata/cdText`. Empty when the disc has none; an error when the drive refuses, which for most
/// drives also means none. Queued on the reader thread, so it runs off the async runtime.
#[tauri::command]
pub async fn get_cd_text(state: State<'_, DiscState>) -> Result<tauri::ipc::Response, String> {
    let disc = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || disc.read_cd_text())
        .await
        .map_err(|error| error.to_string())?
        .map(tauri::ipc::Response::new)
}

/// Ejects the disc in the drive (audio, data or MP3 CD). The reader lets go of the drive first, since an open
/// handle stops the OS ejecting. Files on the disc must already be closed; the frontend only offers eject when
/// paused, and a paused `FilePlayer` holds no file open. Blocks on the drive, so it runs off the async runtime.
#[tauri::command]
pub async fn eject_disc(state: State<'_, DiscState>) -> Result<(), String> {
    let disc = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        disc.release()?;
        eject::eject_disc()
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Opens an audio file for decoding. Its audio is then read in chunks over the `file-track` protocol.
/// `read_ahead: false` turns off the OS's read-ahead, for files on a disc: see `FileSession::open`.
/// Opening reads the file's header, so it runs off the async runtime's threads.
#[tauri::command]
pub async fn open_audio_file(
    path: String,
    read_ahead: Option<bool>,
    registry: State<'_, FileRegistry>,
) -> Result<OpenedFile, String> {
    let registry = registry.inner().clone();
    tauri::async_runtime::spawn_blocking(move || registry.open(&path, read_ahead.unwrap_or(true)))
        .await
        .map_err(|error| error.to_string())?
}

/// Every tag in an audio file (title, artist, track number...), as the file stores them. The frontend picks
/// what it wants. Reads the file's header, so it runs off the async runtime's threads.
#[tauri::command]
pub async fn get_metadata(path: String) -> Result<Vec<FileTag>, String> {
    tauri::async_runtime::spawn_blocking(move || files::read_file_tags(&path))
        .await
        .map_err(|error| error.to_string())?
}

/// Optical discs the system has mounted as folders (data and MP3 CDs). Audio CDs are not included; see `get_toc`.
/// Each disc's folder is also opened up to the frontend's fs plugin, which has no other scope, so the frontend
/// can list the disc's files and read its playlists but nothing else on the machine.
#[tauri::command]
pub async fn list_optical_volumes(app: AppHandle) -> Result<Vec<OpticalVolume>, String> {
    let volumes = tauri::async_runtime::spawn_blocking(optical::list_optical_volumes)
        .await
        .map_err(|error| error.to_string())?;
    volumes
        .iter()
        .try_for_each(|volume| app.fs_scope().allow_directory(&volume.mount_path, true))
        .map_err(|error| error.to_string())?;
    Ok(volumes)
}

/// The media in the drive at `device` (an `OpticalVolume`'s `device`) and its read speed.
#[tauri::command]
pub async fn get_drive_speed(device: String) -> Result<DriveSpeed, String> {
    tauri::async_runtime::spawn_blocking(move || drive_speed::get_drive_speed(&device))
        .await
        .map_err(|error| error.to_string())?
}

/// Asks the drive to read `media` at `kb_per_second` (65535 for its fastest) and returns the speed it took.
#[tauri::command]
pub async fn set_drive_speed(device: String, media: OpticalMedia, kb_per_second: u16) -> Result<DriveSpeed, String> {
    tauri::async_runtime::spawn_blocking(move || drive_speed::set_drive_speed(&device, media, kb_per_second))
        .await
        .map_err(|error| error.to_string())?
}

/// Lets go of a file opened with `open_audio_file`. Async so it runs off the main thread: dropping the last
/// handle closes the file, and closing a file on a stuck disc can block.
#[tauri::command]
pub async fn close_audio_file(id: u32, registry: State<'_, FileRegistry>) -> Result<(), String> {
    let registry = registry.inner().clone();
    tauri::async_runtime::spawn_blocking(move || registry.close(id))
        .await
        .map_err(|error| error.to_string())
}

/// Puts the Snap Layouts overlay over the page's maximise button (`bounds` in CSS pixels). Windows only; does
/// nothing elsewhere. See `snap_overlay`.
#[tauri::command]
pub fn set_snap_overlay(window: tauri::WebviewWindow, bounds: snap_overlay::Bounds) -> Result<(), String> {
    snap_overlay::set(&window, bounds)
}

/// Takes the Snap Layouts overlay away, for when the page's maximise button is hidden.
#[tauri::command]
pub fn remove_snap_overlay(window: tauri::WebviewWindow) -> Result<(), String> {
    snap_overlay::remove(&window)
}
