/**
 * Time limits for waits on things that may never answer: the drive, a disc's files, the audio device.
 * See `devdocs/hang-protection.md`.
 */

/** A wait passed its time limit. The work itself may still be running; it is only no longer waited for. */
export class TimeoutError extends Error {
  override name = "TimeoutError";
}

interface TimeoutOptions {
  milliseconds: number;
  /** The error's message, e.g. "the drive is not responding". */
  message: string;
}

/**
 * Settles like `promise`, or rejects with a `TimeoutError` after `milliseconds`, whichever comes first.
 * It doesn't cancel the work: a drive call that is stuck stays stuck, but the caller can move on.
 */
export const withTimeout = <T>(promise: Promise<T>, { milliseconds, message }: TimeoutOptions): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(message)), milliseconds);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};
