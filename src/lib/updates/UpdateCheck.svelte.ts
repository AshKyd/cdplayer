import { checkForUpdate, type UpdateCheckResult } from "./checkForUpdate";

/**
 * The shortest time a check shows as "checking". The request is often near-instant, which made the button's
 * spinner flicker and look like nothing happened; holding it briefly reads as real work.
 */
const MINIMUM_CHECK_MS = 1200;

interface Options {
  currentVersion: string;
  /** Tests pass a fake. Defaults to `checkForUpdate`. */
  check?: typeof checkForUpdate;
  /** Defaults to `MINIMUM_CHECK_MS`. Tests pass 0. */
  minimumCheckMs?: number;
}

const wait = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

/** One update check's state for a component to show: idle, checking, or the last result. */
export class UpdateCheck {
  /** `null` until the first check finishes. */
  result = $state<UpdateCheckResult | null>(null);
  isChecking = $state(false);
  #currentVersion: string;
  #check: typeof checkForUpdate;
  #minimumCheckMs: number;

  constructor({ currentVersion, check = checkForUpdate, minimumCheckMs = MINIMUM_CHECK_MS }: Options) {
    this.#currentVersion = currentVersion;
    this.#check = check;
    this.#minimumCheckMs = minimumCheckMs;
  }

  /** Runs a check unless one is already running. Takes at least `minimumCheckMs`, even when the answer is quicker. */
  async run(): Promise<void> {
    if (this.isChecking) return;
    this.isChecking = true;
    const [result] = await Promise.all([this.#check({ currentVersion: this.#currentVersion }), wait(this.#minimumCheckMs)]);
    this.result = result;
    this.isChecking = false;
  }
}
