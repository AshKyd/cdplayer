import { invoke } from "@tauri-apps/api/core";
import { withTimeout } from "$lib/async/withTimeout";
import { createLogger } from "$lib/debugLog/debugLog";
import type { Problem } from "$lib/notifications/notifications.svelte";

const log = createLogger("eject");

interface Options {
  /** Opens the tray. Defaults to the `eject_disc` command; tests pass a fake drive. */
  ejectCommand?: () => Promise<void>;
  /** Called once the tray has opened, so the watchers can look at the drive straight away instead of on their next poll. */
  onEjected?: () => void;
  /** Called with a toast when the drive wouldn't eject. */
  onProblem?: (problem: Problem) => void;
  /**
   * Longest the eject may take before it is reported as failed. Above Rust's 20 s limit on the OS eject, so
   * Rust's own error usually arrives first; this catches a command Rust never answers at all.
   */
  timeoutMs?: number;
}

/**
 * Ejects the disc in the drive, whatever is on it (audio, data or MP3). The page only offers this while
 * paused: a paused `CDPlayer` reads nothing and a paused `FilePlayer` holds no file open, so nothing in the
 * app stops the OS ejecting. The players then notice the empty drive the same way as a hardware eject, which
 * keeps the resume point, so the same disc put back carries on where it was.
 */
export class DiscEjector {
  /** True from the button press until the drive has answered, so a second press does nothing. */
  ejecting = $state(false);

  #ejectCommand: () => Promise<void>;
  #onEjected: () => void;
  #onProblem: (problem: Problem) => void;
  #timeoutMs: number;

  constructor({
    ejectCommand = () => invoke<void>("eject_disc"),
    onEjected = () => {},
    onProblem = () => {},
    timeoutMs = 30_000,
  }: Options = {}) {
    this.#ejectCommand = ejectCommand;
    this.#onEjected = onEjected;
    this.#onProblem = onProblem;
    this.#timeoutMs = timeoutMs;
  }

  /** Opens the tray. Never rejects: a failure is logged and shown as a toast. */
  async eject(): Promise<void> {
    if (this.ejecting) return;
    this.ejecting = true;
    log.info("Ejecting");
    const started = performance.now();

    const ejected = await withTimeout(this.#ejectCommand(), {
      milliseconds: this.#timeoutMs,
      message: "the drive did not answer",
    })
      .then(() => true)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        log.error("Eject failed", { error: message });
        this.#onProblem({ variant: "error", title: "Couldn't eject the disc", message, key: "eject" });
        return false;
      });

    this.ejecting = false;
    if (!ejected) return;
    log.info("Ejected", { milliseconds: Math.round(performance.now() - started) });
    this.#onEjected();
  }
}
