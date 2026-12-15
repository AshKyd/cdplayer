# Drive speed

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

Slows the optical drive down while an MP3 disc's files play, so it turns slowly and quietly instead of reading in bursts at full speed and spinning down in between. It never asks for full speed while playing: even after a seek, the slow speed fills the prebuffer in well under a second, and every speed change makes the drive re-spin. It gives the drive its own speed back when the app closes.

Audio CDs don't use the JS side of this: the CD bridge asks for 4x once per open through `set_drive_speed()` in Rust ([cd-bridge.md](cd-bridge.md)).

Rust only talks to the drive. Which speed to ask for, and when, is decided in JS.

## Files

- `src-tauri/src/volumes/drive_speed/mod.rs`: `get_drive_speed()`, `set_drive_speed()`, `OpticalMedia`, `DriveSpeed`.
- `src-tauri/src/volumes/drive_speed/macos.rs`: the IOKit speed ioctls.
- `src-tauri/src/volumes/drive_speed/mmc.rs`: the MMC commands, shared by Linux and Windows, behind a `Scsi` trait. `Scsi`, `Transfer` and `open_scsi_drive` are also used by the CD-Text read ([cd-text.md](cd-text.md)).
- `src-tauri/src/volumes/drive_speed/linux.rs`: `SG_IO` transport.
- `src-tauri/src/volumes/drive_speed/windows.rs`: `IOCTL_SCSI_PASS_THROUGH_DIRECT` transport.
- `src/lib/drive/driveSpeed.ts`: `OpticalMedia`, `DriveSpeed`, `ONE_X_KB_PER_SECOND`, `MAX_DRIVE_SPEED`, `tauriDriveSpeedCommands`.
- `src/lib/drive/DriveSpeedController.ts`: finds and sets the speed for one disc.
- `src/lib/drive/DiscDriveSpeed.ts`: joins `FilePlayer`'s `onReadRate` to the loaded disc's controller.

## API

- `get_drive_speed(device) -> { media, kb_per_second, verified }`. `device` is `OpticalVolume.device` ([optical-volumes.md](optical-volumes.md)). `media` is `cd`, `dvd` or `bd`.
- `set_drive_speed(device, media, kb_per_second) -> { media, kb_per_second, verified }`. `65535` asks for the drive's fastest. The result is the speed read back from the drive, which may differ from what was asked.
- `verified` is false when the drive won't report its speed. `kb_per_second` is then only what was asked for.
- `new DriveSpeedController({ device, commands, commandTimeoutMs })`: `readSteady({ bytesPerSecond })`, `restore()`.
- `new DiscDriveSpeed({ commands })`: `setDisc(volume | null)`, `applyReadRate({ path, bytesPerSecond })`, `isOnDisc(path)`, `restore()`.

## Behaviour

- The page calls `setDisc(volume)` as soon as `VolumeFilesLoader` sees the disc mounted (`onSeen`), before its folders are listed or anything plays, and again when its files load. Setting the same disc again keeps its controller and the speed it found.
- `setDisc(volume)` slows the drive straight away, for 200 KB/s (`ASSUMED_FILE_BYTES_PER_SECOND`, more than any MP3 needs). Waiting for the first file left the drive at full speed for seconds while every file's tags were read.
- A disc with nothing to play (`onNoFiles`) gets its full speed back (`restore()`) and is dropped from speed control.
- `FilePlayer` sends `onReadRate` (the file's path and bytes per second) each time it opens a file ([file-player.md](file-player.md)). `DiscDriveSpeed` passes it on only for files on the loaded disc, so dropped files can't change the drive's speed. It only changes the speed for a file that needs more than the speed already set.
- Starting, seeking, an underrun and stopping don't change the speed.
- The speed needed is the file's data rate × 3 (`STEADY_HEADROOM`). The controller tries 1x, 2x, 4x, 8x and 16x of the media's 1x (`STEADY_LADDER`), from the lowest that is at least that speed. It doesn't set full speed first.
- How a change is checked: after each set, the speed is read back. It took if it is at least what the file needs and no more than twice what was asked (`IGNORED_ABOVE_ASKED`). Higher means the drive ignored it (it reports its full speed, or the speed an earlier run left). Lower means the drive rounded down too far. Either way the next rung is tried.
- The speed found is kept for the disc and reused for later files. If no rung takes, the drive is left as it is and the search isn't repeated.
- Calls run one at a time, in order. A file that the current speed already covers sends nothing, since each change makes the drive re-spin.
- If the drive can't be asked (unsupported, disc gone), the controller turns itself off. A call that doesn't answer within `commandTimeoutMs` (`SPEED_CALL_TIMEOUT_MS`, 25 s: longer than Rust's two 10 s commands, see [hang-protection.md](hang-protection.md)) counts as that too, so the queue never waits behind a stuck ioctl.
- The page calls `setDisc(null)` before clearing an ejected disc's playlist, and `restore()` on `beforeunload`.
- Files on the loaded disc are opened with read-ahead off ([file-decoder.md](file-decoder.md)), so the player's 10 s reads (`DISC_FILE_CHUNK_SECONDS`) reach the drive instead of one large read-ahead. Once the 30 s lead is full, that is one read about every 10 s.
- macOS: `DKIOC{CD,DVD,BD}{GET,SET}SPEED` on `/dev/rdiskN`. They work while the disc is mounted and need no special rights. A data disc is mounted from a slice (`/dev/disk4s0`), whose node is root-only, so the slice is dropped and the whole disk (`/dev/rdisk4`) is opened. macOS gives the console user that node. Only the ioctl for the inserted media works, which is how the media is found.
- Linux and Windows: GET CONFIGURATION (the current profile gives the media), SET CD SPEED for CDs, SET STREAMING for DVD and Blu-ray (their drives often ignore SET CD SPEED), and GET PERFORMANCE to read the speed back. `65535` on SET STREAMING sets Restore Drive Defaults.
- Only `/dev/diskN` (or a slice of it), `/dev/srN` and `\\.\X:` are opened.

## Logging

Every step goes to the debug log ([debug-log.md](debug-log.md)) under `[drive-speed]`, so a user's log shows whether it worked on their drive:

- `DiscDriveSpeed`: the disc set (device, mount path), each read rate from `FilePlayer` and whether its file is on the disc, and the restore on close.
- `DriveSpeedController`: each request and the mode it came from, requests skipped because the speed already covers them, the ladder (`neededKb`, `oneXKb`, `rungs`), each rung tried with `result` `accepted`, `ignored` or `rounded too low`, the speed found or reused, and "control turned off" (warn) with the error.
- Rust: each get/set with device, media, asked KB/s, the result or error and how long it took (a re-spin shows as a long time). macOS logs each media's speed ioctl that fails; Linux and Windows log the current profile, the SET command and its result, and the GET PERFORMANCE reply.

## Limits

- Tested by hand on macOS only, with an ASUS BC-12D2HT and a DVD-R: it ignores 1x and rounds 4x down to 2.1x (2770 KB/s), and the read-back matches the measured read rate.
- Windows, with the same drive and an audio CD, without admin rights: GET CONFIGURATION, SET CD SPEED and GET PERFORMANCE all work. It takes 4x, but only reports a speed back once set to its own speed (4762 KB/s), so a slowed read is unverified.
- Linux has not been run on a drive. It needs read-write access to `/dev/srN` (the `cdrom` group) for the speed commands.
- A DVD's slowest speed is still far faster than an MP3 needs, so the drive still idles between reads, only at a lower speed.
- A seek after the first file needs no speed change, so it is as quiet as steady play. The first search for a disc's speed still re-spins the drive once per rung.
- macOS reads the disc to mount it before the app can see it, and the app only checks for discs every few seconds (`VolumeWatcher`), so the drive still runs at full speed briefly when a disc goes in.
- A disc that appears while another disc's files are playing isn't slowed until its own files load.
- If the app is killed while the drive is slowed, it stays slowed until the next disc or another app sets it.
