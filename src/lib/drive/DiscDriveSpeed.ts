import { createLogger } from "$lib/debugLog/debugLog";
import type { FileReadRate } from "$lib/playback/FilePlayer.svelte";
import { isInside, normalisePath } from "$lib/volumes/paths";
import type { OpticalVolume } from "$lib/volumes/types";
import { DriveSpeedController } from "./DriveSpeedController";
import { tauriDriveSpeedCommands, type DriveSpeedCommands } from "./driveSpeed";

const log = createLogger("drive-speed");

interface Options {
  /** Talks to the drive. Defaults to the Tauri commands; tests pass a fake drive. */
  commands?: DriveSpeedCommands;
}

/**
 * Joins the `FilePlayer`'s read rate to the drive of the MP3 disc being played. Holds one `DriveSpeedController`
 * for the loaded disc, and none for dropped files, which aren't on a disc.
 */
export class DiscDriveSpeed {
  #commands: DriveSpeedCommands;
  #controller: DriveSpeedController | null = null;
  #mountPath: string | null = null;

  constructor({ commands = tauriDriveSpeedCommands }: Options = {}) {
    this.#commands = commands;
  }

  /**
   * The disc whose files are now playing, or `null` once it has gone. Call with `null` before clearing an ejected
   * disc's playlist, so nothing more is sent to a drive that has nothing in it.
   */
  setDisc(volume: OpticalVolume | null): void {
    log.debug("Disc for speed control", { device: volume?.device ?? null, mountPath: volume?.mount_path ?? null });
    this.#controller = volume
      ? new DriveSpeedController({
          device: volume.device,
          commands: this.#commands,
        })
      : null;
    this.#mountPath = volume ? normalisePath(volume.mount_path) : null;
  }

  /**
   * `FilePlayer`'s `onReadRate`: slows the drive to suit a file it opened. Files that aren't on the loaded disc
   * (dropped files) are logged and left alone, so they can't change the disc drive's speed.
   */
  applyReadRate({ path, bytesPerSecond }: FileReadRate): void {
    const isOnDisc = this.isOnDisc(path);
    log.debug("Read rate", { path, bytesPerSecond, isOnDisc });
    if (!this.#controller || !isOnDisc) return;
    void this.#controller.readSteady({ bytesPerSecond });
  }

  /** Whether `path` is on the loaded disc, where the OS's read-ahead is turned off (see `FileSession::open`). */
  isOnDisc(path: string): boolean {
    return this.#mountPath !== null && isInside(normalisePath(path), this.#mountPath);
  }

  /** Gives the drive its own speed back, for when the app closes. */
  restore(): void {
    log.debug("Restoring drive speed on close", { hasDisc: this.#controller !== null });
    void this.#controller?.restore();
  }
}
