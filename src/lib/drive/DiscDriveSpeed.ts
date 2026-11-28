import { createLogger } from "$lib/debugLog/debugLog";
import type { ReadPace } from "$lib/playback/FilePlayer.svelte";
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
 * Joins the `FilePlayer`'s read pace to the drive of the MP3 disc being played. Holds one `DriveSpeedController`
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
   * disc's playlist, so its `idle` pace isn't sent to a drive that has nothing in it.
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

  /** `FilePlayer`'s `onReadPace`. */
  applyPace(pace: ReadPace): void {
    // Dropped files pace too; logged so "nothing happened" can be told apart from "no disc loaded".
    log.debug("Read pace", { ...pace, hasDisc: this.#controller !== null });
    if (!this.#controller) return;
    if (pace.pace === "fast") void this.#controller.readFast();
    if (pace.pace === "steady") void this.#controller.readSteady(pace);
    if (pace.pace === "idle") void this.#controller.restore();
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
