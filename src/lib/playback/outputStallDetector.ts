/**
 * Notices when the audio output stops pulling audio while it should be playing. The context clock
 * (`AudioContext.currentTime`) only moves as the output takes audio; if the output stalls (the audio device or
 * the system's audio server hiccups, an output reconfigures), the clock stops while the wall clock keeps going.
 * Scheduled audio then plays late, heard as a pause, and nothing else in Web Audio reports it.
 *
 * Fed one pair of clock readings at a time; pure, so it is tested without audio hardware.
 */

/** One reading of both clocks, taken together. */
export interface ClockSample {
  /** `AudioContext.currentTime`. */
  contextSeconds: number;
  /** A wall clock in seconds, e.g. `performance.now() / 1000`. */
  wallSeconds: number;
}

/** A stall that has ended. */
export interface OutputStall {
  /** How far the context clock fell behind the wall clock: roughly how long the audio paused. */
  stallMs: number;
  /** Wall-clock seconds from the last reading before the stall to the reading that saw it end. */
  overSeconds: number;
}

interface Options {
  /** A stall shorter than this isn't reported. 50 ms is about the shortest gap heard as a pause. */
  thresholdSeconds?: number;
  /**
   * How far one reading may lag without counting towards a stall. The context clock moves in steps of the output's
   * buffer (a few to tens of ms), so one reading can be behind and the next ahead.
   */
  jitterSeconds?: number;
}

const roundTo = (value: number, places: number) => Number(value.toFixed(places));

export class OutputStallDetector {
  #thresholdSeconds: number;
  #jitterSeconds: number;
  #last: ClockSample | null = null;
  /** How far the context clock has fallen behind since the current stall began, in seconds. */
  #lagSeconds = 0;
  /** Wall time of the last reading before the current stall began. */
  #stallStartedAt = 0;

  constructor({ thresholdSeconds = 0.05, jitterSeconds = 0.01 }: Options = {}) {
    this.#thresholdSeconds = thresholdSeconds;
    this.#jitterSeconds = jitterSeconds;
  }

  /** Forgets the readings so far. Call whenever the output isn't meant to be playing (paused, nothing scheduled). */
  reset(): void {
    this.#last = null;
    this.#lagSeconds = 0;
  }

  /** Takes the next reading. Returns the stall it ended, if one long enough just ended. */
  sample(sample: ClockSample): OutputStall | null {
    const last = this.#last;
    this.#last = sample;
    if (!last) return null;

    // ---- The context clock fell behind this reading: a stall begins or goes on ----
    const readingLag = sample.wallSeconds - last.wallSeconds - (sample.contextSeconds - last.contextSeconds);
    if (readingLag >= this.#jitterSeconds) {
      if (this.#lagSeconds === 0) this.#stallStartedAt = last.wallSeconds;
      this.#lagSeconds += readingLag;
      return null;
    }

    // ---- The clock kept pace: anything owed is over ----
    // A lagging reading followed by one ahead of time is the clock's step size, not a stall, so it cancels out.
    // Comparing reading by reading (not against a fixed start) also keeps the device's slow drift from the wall
    // clock from adding up into a false stall over a long run.
    const stallSeconds = this.#lagSeconds + Math.min(0, readingLag);
    this.#lagSeconds = 0;
    if (stallSeconds < this.#thresholdSeconds) return null;
    return {
      stallMs: roundTo(stallSeconds * 1000, 1),
      overSeconds: roundTo(sample.wallSeconds - this.#stallStartedAt, 2),
    };
  }
}
