import { invoke } from "@tauri-apps/api/core";

/** The kind of disc in the drive. Mirrors `OpticalMedia` in `src-tauri/src/volumes/drive_speed/mod.rs`. */
export type OpticalMedia = "cd" | "dvd" | "bd";

/** What the drive says its read speed is. */
export interface DriveSpeed {
  media: OpticalMedia;
  kbPerSecond: number;
  /** False when the drive wouldn't say, so `kbPerSecond` is only what was asked for. */
  verified: boolean;
}

/** Talks to the drive. `tauriDriveSpeedCommands` is the real one; tests pass a fake drive. */
export interface DriveSpeedCommands {
  getSpeed(device: string): Promise<DriveSpeed>;
  setSpeed(request: { device: string; media: OpticalMedia; kbPerSecond: number }): Promise<DriveSpeed>;
}

/** 1x for each media in KB/s (1000 bytes), as the drive counts it: IOKit's `kCDSpeedMin`, `kDVDSpeedMin`, `kBDSpeedMin`. */
export const ONE_X_KB_PER_SECOND: Record<OpticalMedia, number> = {
  cd: 176,
  dvd: 1350,
  bd: 4390,
};

/** Asks the drive for its fastest speed (MMC's "drive decides"). */
export const MAX_DRIVE_SPEED = 0xffff;

interface RustDriveSpeed {
  media: OpticalMedia;
  kb_per_second: number;
  verified: boolean;
}

const fromRust = ({ media, kb_per_second, verified }: RustDriveSpeed): DriveSpeed => ({
  media,
  kbPerSecond: kb_per_second,
  verified,
});

/** The `get_drive_speed` and `set_drive_speed` commands. */
export const tauriDriveSpeedCommands: DriveSpeedCommands = {
  getSpeed: (device) => invoke<RustDriveSpeed>("get_drive_speed", { device }).then(fromRust),
  setSpeed: ({ device, media, kbPerSecond }) =>
    invoke<RustDriveSpeed>("set_drive_speed", {
      device,
      media,
      kbPerSecond,
    }).then(fromRust),
};
