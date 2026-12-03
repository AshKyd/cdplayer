# Drive speed

Slows the optical drive down while an MP3 disc's files play, so it turns slowly and steadily instead of reading in bursts at full speed and spinning down in between. It reads at full speed for the first read after a start, seek or underrun, and gives the drive its own speed back when playing stops.

Rust only talks to the drive. Which speed to ask for, and when, is decided in JS.

## Files

- `src-tauri/src/volumes/drive_speed/mod.rs`: `get_drive_speed()`, `set_drive_speed()`, `OpticalMedia`, `DriveSpeed`.
- `src-tauri/src/volumes/drive_speed/macos.rs`: the IOKit speed ioctls.
- `src-tauri/src/volumes/drive_speed/mmc.rs`: the MMC commands, shared by Linux and Windows, behind a `Scsi` trait. `Scsi`, `Transfer` and `open_scsi_drive` are also used by the CD-Text read ([cd-text.md](cd-text.md)).
- `src-tauri/src/volumes/drive_speed/linux.rs`: `SG_IO` transport.
- `src-tauri/src/volumes/drive_speed/windows.rs`: `IOCTL_SCSI_PASS_THROUGH_DIRECT` transport.
- `src/lib/drive/driveSpeed.ts`: `OpticalMedia`, `DriveSpeed`, `ONE_X_KB_PER_SECOND`, `MAX_DRIVE_SPEED`, `tauriDriveSpeedCommands`.
- `src/lib/drive/DriveSpeedController.ts`: finds and sets the speed for one disc.
- `src/lib/drive/DiscDriveSpeed.ts`: joins `FilePlayer`'s `onReadPace` to the loaded disc's controller.

## API

- `get_drive_speed(device) -> { media, kb_per_second, verified }`. `device` is `OpticalVolume.device` ([optical-volumes.md](optical-volumes.md)). `media` is `cd`, `dvd` or `bd`.
- `set_drive_speed(device, media, kb_per_second) -> { media, kb_per_second, verified }`. `65535` asks for the drive's fastest. The result is the speed read back from the drive, which may differ from what was asked.
- `verified` is false when the drive won't report its speed. `kb_per_second` is then only what was asked for.
- `new DriveSpeedController({ device, commands, commandTimeoutMs })`: `readFast()`, `readSteady({ bytesPerSecond })`, `restore()`.
- `new DiscDriveSpeed({ commands })`: `setDisc(volume | null)`, `applyPace(pace)`, `isOnDisc(path)`, `restore()`.

## Behaviour

- `FilePlayer` sends `fast` when a run starts and on a seek or underrun, `steady` (with the file's bytes per second) once its 15 s lead is full, and `idle` when it stops ([file-player.md](file-player.md)).
- The steady speed is the file's data rate × 3 (`STEADY_HEADROOM`). The controller tries 1x, 2x, 4x, 8x and 16x of the media's 1x (`STEADY_LADDER`), from the lowest that is at least that speed.
- How a change is checked: after each set, the speed is read back. It took if it is below the full speed and at least what the file needs. An unchanged speed means the drive ignored it. A speed below what is needed means the drive rounded down too far. Either way the next rung is tried.
- The speed found is kept for the disc and reused for later files. If no rung takes, the drive stays at full speed and the search isn't repeated.
- Calls run one at a time, in order. Asking for the mode already set does nothing, since each change makes the drive re-spin.
- If the drive can't be asked (unsupported, disc gone), the controller turns itself off. A call that doesn't answer within `commandTimeoutMs` (15 s) counts as that too, so the queue never waits behind a stuck ioctl.
- The page calls `setDisc(null)` before clearing an ejected disc's playlist, and `restore()` on `beforeunload`.
- Files on the loaded disc are opened with read-ahead off ([file-decoder.md](file-decoder.md)), so the player's 2 s reads reach the drive instead of one large read-ahead.
- macOS: `DKIOC{CD,DVD,BD}{GET,SET}SPEED` on `/dev/rdiskN`. They work while the disc is mounted and need no special rights. Only the ioctl for the inserted media works, which is how the media is found.
- Linux and Windows: GET CONFIGURATION (the current profile gives the media), SET CD SPEED for CDs, SET STREAMING for DVD and Blu-ray (their drives often ignore SET CD SPEED), and GET PERFORMANCE to read the speed back. `65535` on SET STREAMING sets Restore Drive Defaults.
- Only `/dev/diskN`, `/dev/srN` and `\\.\X:` are opened.

## Logging

Every step goes to the debug log ([debug-log.md](debug-log.md)) under `[drive-speed]`, so a user's log shows whether it worked on their drive:

- `DiscDriveSpeed`: the disc set (device, mount path), each read pace from `FilePlayer`, and the restore on close.
- `DriveSpeedController`: each request and the mode it came from, requests skipped because the mode is already set, the ladder (`neededKb`, `fastKb`, `oneXKb`, `rungs`), each rung tried with `result` `accepted`, `ignored` or `rounded too low`, the speed found or reused, and "control turned off" (warn) with the error.
- Rust: each get/set with device, media, asked KB/s, the result or error and how long it took (a re-spin shows as a long time). macOS logs each media's speed ioctl that fails; Linux and Windows log the current profile, the SET command and its result, and the GET PERFORMANCE reply.

## Limits

- Tested by hand on macOS only, with an ASUS BC-12D2HT and a DVD-R: it ignores 1x and rounds 4x down to 2.1x (2770 KB/s), and the read-back matches the measured read rate.
- Linux and Windows have not been run on a drive. Linux needs read-write access to `/dev/srN` (the `cdrom` group) for the speed commands.
- A DVD's slowest speed is still far faster than an MP3 needs, so the drive still idles between reads, only at a lower speed.
- A speed change makes the drive re-spin, so seeks are louder than steady play.
- If the app is killed while the drive is slowed, it stays slowed until the next disc or another app sets it.
