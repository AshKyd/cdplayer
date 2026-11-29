import { withTimeout } from "$lib/async/withTimeout";
import { createLogger } from "$lib/debugLog/debugLog";
import {
  MAX_DRIVE_SPEED,
  ONE_X_KB_PER_SECOND,
  type DriveSpeed,
  type DriveSpeedCommands,
  type OpticalMedia,
} from "./driveSpeed";

interface Options {
  /** The drive, as `OpticalVolume.device` gives it. */
  device: string;
  /** Talks to the drive. The page passes `tauriDriveSpeedCommands`; tests pass a fake drive. */
  commands: DriveSpeedCommands;
  /** Longest one drive call may take. */
  commandTimeoutMs?: number;
}

/**
 * How much faster than the file's data rate the drive must read when slowed down. Room for seeking to the next
 * file, retries around a scratch, and refilling the lead.
 */
const STEADY_HEADROOM = 3;

/** Speeds tried for steady reading, as multiples of the media's 1x. A drive ignores speeds below its slowest. */
const STEADY_LADDER = [1, 2, 4, 8, 16];

type Mode = "fast" | "steady" | "default";

/** Why a rung was kept or passed over, for the log. */
const rungResult = ({ isAccepted, tookKb, fastKb }: { isAccepted: boolean; tookKb: number; fastKb: number }) => {
  if (isAccepted) return "accepted";
  return tookKb >= fastKb ? "ignored" : "rounded too low";
};

/**
 * Verbose on purpose: drives differ in which speeds they take, and this is only hand-tested on one, so the debug
 * log has to show every request, every rung tried and why it was kept or passed over.
 */
const log = createLogger("drive-speed");

/**
 * Slows an optical drive down while a disc's files play, so it turns slowly and steadily instead of reading in
 * bursts at full speed and spinning down in between. It goes back to full speed for the first read after a start,
 * a seek or an underrun, and when playing stops. One controller per disc in the drive.
 *
 * Drives don't all take every speed: one may round a request down to a speed it supports, or ignore a request
 * below its slowest. So every change is checked by reading the speed back. The slowest accepted speed is found
 * once per disc by trying `STEADY_LADDER` from the bottom, and reused after that.
 *
 * Calls run one at a time, in order. A request for the mode it is already in does nothing, because each speed
 * change makes the drive re-spin, which is the noise this avoids. If the drive can't be asked at all (another
 * platform, or the disc has gone), the controller turns itself off.
 */
export class DriveSpeedController {
  #device: string;
  #commands: DriveSpeedCommands;
  /** The chain every drive call waits its turn on. */
  #queue: Promise<void> = Promise.resolve();
  #isDisabled = false;
  #media: OpticalMedia | null = null;
  /** The mode last asked for; requests are compared against this, not the one still running. */
  #wantedMode: Mode = "default";
  /** KB/s needed by the last steady request, so a faster file can redo the search. */
  #wantedSteadyKb = 0;
  /** What the drive reports at full speed, to tell an ignored request from an accepted one. */
  #fastKb: number | null = null;
  /** The slowest speed this disc's drive took, with the need it was found for. `null` until found. */
  #steady: { kbPerSecond: number; forNeededKb: number } | null = null;
  /** True when no rung of the ladder was accepted, so the search isn't repeated for every file. */
  #hasNoSteadySpeed = false;

  #commandTimeoutMs: number;

  constructor({ device, commands, commandTimeoutMs = 15_000 }: Options) {
    this.#commandTimeoutMs = commandTimeoutMs;
    this.#device = device;
    this.#commands = commands;
  }

  /** Full speed, for the first read after a start, seek or underrun. */
  readFast(): Promise<void> {
    if (this.#wantedMode === "fast") return this.#skip("fast");
    log.debug("Fast speed requested", { device: this.#device, from: this.#wantedMode });
    this.#wantedMode = "fast";
    return this.#enqueue(() => this.#setFast());
  }

  /** As slow as the drive allows for a file read at `bytesPerSecond`, with headroom. */
  readSteady({ bytesPerSecond }: { bytesPerSecond: number }): Promise<void> {
    const neededKb = Math.ceil((bytesPerSecond * STEADY_HEADROOM) / 1000);
    if (this.#wantedMode === "steady" && neededKb <= this.#wantedSteadyKb) return this.#skip("steady", { neededKb });
    log.debug("Steady speed requested", {
      device: this.#device,
      from: this.#wantedMode,
      bytesPerSecond,
      neededKb,
    });
    this.#wantedMode = "steady";
    this.#wantedSteadyKb = neededKb;
    return this.#enqueue(() => this.#setSteady(neededKb));
  }

  /** Back to the drive's own (fastest) speed, for when playing stops or the app closes. */
  restore(): Promise<void> {
    if (this.#wantedMode === "default") return this.#skip("default");
    log.debug("Default speed requested", { device: this.#device, from: this.#wantedMode });
    this.#wantedMode = "default";
    return this.#enqueue(() => this.#setFast());
  }

  /** A request for the mode already set: nothing to send, since each change makes the drive re-spin. */
  #skip(mode: Mode, details: Record<string, unknown> = {}): Promise<void> {
    log.debug("Speed request skipped, already set", { device: this.#device, mode, ...details });
    return this.#queue;
  }

  // ---- Drive calls ----

  #enqueue(task: () => Promise<void>): Promise<void> {
    this.#queue = this.#queue.then(async () => {
      if (this.#isDisabled) return log.debug("Speed request dropped, control is off", { device: this.#device });
      await task().catch((error: unknown) => {
        // A drive that can't be asked now won't be asked later either: no more calls for this disc.
        this.#isDisabled = true;
        log.warn("Drive speed control turned off", {
          device: this.#device,
          error: String(error),
        });
      });
    });
    return this.#queue;
  }

  /**
   * Waits for one drive call at most `#commandTimeoutMs`. A call that doesn't answer throws, which turns control
   * off for this disc (`#enqueue`), so the queue moves on instead of waiting behind it for good.
   */
  #inTime<T>(call: Promise<T>): Promise<T> {
    return withTimeout(call, { milliseconds: this.#commandTimeoutMs, message: "the drive didn't answer a speed request" });
  }

  async #mediaInDrive(): Promise<OpticalMedia> {
    this.#media ??= (await this.#inTime(this.#commands.getSpeed(this.#device))).media;
    return this.#media;
  }

  async #set(kbPerSecond: number): Promise<DriveSpeed> {
    const media = await this.#mediaInDrive();
    const speed = await this.#inTime(
      this.#commands.setSpeed({
        device: this.#device,
        media,
        kbPerSecond,
      }),
    );
    log.debug("Drive speed set", {
      device: this.#device,
      asked: kbPerSecond,
      ...speed,
    });
    return speed;
  }

  async #setFast(): Promise<void> {
    this.#fastKb = (await this.#set(MAX_DRIVE_SPEED)).kbPerSecond;
  }

  async #setSteady(neededKb: number): Promise<void> {
    // A speed already found for at least this need is reused as is.
    if (this.#steady && neededKb <= this.#steady.forNeededKb) {
      log.debug("Reusing the steady speed found earlier", { device: this.#device, neededKb, ...this.#steady });
      return void (await this.#set(this.#steady.kbPerSecond));
    }
    if (this.#hasNoSteadySpeed) {
      return log.debug("No steady speed for this disc, staying fast", { device: this.#device, neededKb });
    }

    // Full speed first if it hasn't been seen yet (the drive may still be slowed from an earlier run).
    if (this.#fastKb === null) await this.#setFast();
    const fastKb = this.#fastKb ?? MAX_DRIVE_SPEED;
    const oneX = ONE_X_KB_PER_SECOND[await this.#mediaInDrive()];
    const rungs = STEADY_LADDER.map((multiple) => Math.round(multiple * oneX)).filter(
      (kbPerSecond) => kbPerSecond >= neededKb && kbPerSecond < fastKb,
    );

    log.debug("Searching for a steady speed", { device: this.#device, neededKb, fastKb, oneXKb: oneX, rungs });

    for (const kbPerSecond of rungs) {
      const { kbPerSecond: tookKb, verified } = await this.#set(kbPerSecond);
      // Unchanged means ignored; below what is needed means rounded down too far. Either way, try the next rung.
      const isAccepted = !verified || (tookKb < fastKb && tookKb >= neededKb);
      log.debug("Steady rung tried", {
        device: this.#device,
        askedKb: kbPerSecond,
        tookKb,
        verified,
        result: rungResult({ isAccepted, tookKb, fastKb }),
      });
      if (!isAccepted) continue;
      this.#steady = {
        kbPerSecond: verified ? tookKb : kbPerSecond,
        forNeededKb: neededKb,
      };
      log.debug("Steady speed found", { device: this.#device, ...this.#steady });
      return;
    }

    // Nothing slower took: stay fast, and don't try again for this disc.
    log.debug("No rung was accepted, staying fast for this disc", { device: this.#device, neededKb, rungs });
    this.#hasNoSteadySpeed = true;
    await this.#setFast();
  }
}
