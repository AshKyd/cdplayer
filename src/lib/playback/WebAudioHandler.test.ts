import { describe, expect, it, vi } from "vitest";
import { FakeAudioContext, silence } from "./FakeAudioContext.testing";
import { WebAudioHandler } from "./WebAudioHandler";

const setup = () => {
  const context = new FakeAudioContext();
  const handler = new WebAudioHandler({ createContext: () => context as unknown as AudioContext });
  const interruptions: boolean[] = [];
  handler.onInterruption = (interrupted) => interruptions.push(interrupted);
  return { context, handler, interruptions };
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("WebAudioHandler", () => {
  describe("appendBuffer", () => {
    const decodedBuffer = (seconds: number, sampleRate = 44100) =>
      ({ length: Math.round(seconds * sampleRate), sampleRate }) as AudioBuffer;

    it("schedules decoded buffers back to back", () => {
      const { handler } = setup();

      handler.appendBuffer(decodedBuffer(2));
      handler.appendBuffer(decodedBuffer(3));

      expect(handler.hasQueuedAudio).toBe(true);
      expect(handler.leadSeconds).toBeCloseTo(5.05, 2);
    });

    it("ignores an empty buffer", () => {
      const { handler } = setup();

      handler.appendBuffer(decodedBuffer(0));

      expect(handler.hasQueuedAudio).toBe(false);
    });

    it("rejects audio that isn't 44.1 kHz", () => {
      const { handler } = setup();

      expect(() => handler.appendBuffer(decodedBuffer(1, 48000))).toThrow("44100");
    });
  });

  describe("output stalls", () => {
    /** A handler whose wall clock is the test's, ticking with fake timers. */
    const setupWithClock = () => {
      vi.useFakeTimers();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      let wallMs = 0;
      const context = new FakeAudioContext();
      const handler = new WebAudioHandler({ createContext: () => context as unknown as AudioContext, now: () => wallMs });
      /** Moves both clocks on by `ms`, the context clock only by `contextMs`, and lets the stall check run. */
      const advance = async (ms: number, contextMs = ms) => {
        wallMs += ms;
        context.currentTime += contextMs / 1000;
        await vi.advanceTimersByTimeAsync(ms);
      };
      const stallLogs = () => warn.mock.calls.filter((args) => String(args.join(" ")).includes("Audio output stalled"));
      return { context, handler, advance, stallLogs };
    };

    it("logs when the output clock stands still while playing", async () => {
      const { handler, advance, stallLogs } = setupWithClock();
      handler.appendSegment(silence(30));

      await advance(250);
      await advance(250, 0);
      await advance(250);

      expect(stallLogs()).toHaveLength(1);
      vi.useRealTimers();
    });

    it("doesn't count time spent paused", async () => {
      const { handler, advance, stallLogs } = setupWithClock();
      handler.appendSegment(silence(30));
      await advance(250);

      await handler.suspend();
      await advance(5000, 0);
      await handler.resume();
      await advance(250);
      await advance(250);

      expect(stallLogs()).toHaveLength(0);
      vi.useRealTimers();
    });
  });

  describe("pausing before the first segment", () => {
    it("creates the context suspended, and runs it again on resume", async () => {
      const { context, handler } = setup();

      await handler.suspend();
      handler.appendSegment(silence(1));
      expect(context.state).toBe("suspended");

      await handler.resume();
      expect(context.state).toBe("running");
    });

    it("doesn't treat a requested pause as an interruption", async () => {
      const { handler, interruptions } = setup();
      handler.appendSegment(silence(1));

      await handler.suspend();
      await handler.resume();

      expect(interruptions).toEqual([]);
    });
  });

  describe("interruptions", () => {
    it("stops waiting for a resume that never settles and reports an interruption", async () => {
      vi.useFakeTimers();
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const { context, handler, interruptions } = setup();
      handler.appendSegment(silence(1));
      await handler.suspend();
      context.resumeHangs = true;

      const resuming = handler.resume();
      await vi.advanceTimersByTimeAsync(3000);

      expect(await resuming).toBe(false);
      expect(interruptions).toEqual([true]);
      vi.useRealTimers();
    });

    it("reports an unrequested stop, tries to resume, and reports recovery", async () => {
      const { context, handler, interruptions } = setup();
      handler.appendSegment(silence(1));
      const resumeCallsBefore = context.resumeCalls;

      context.setState("suspended");
      await flush();

      expect(context.resumeCalls).toBeGreaterThan(resumeCallsBefore);
      expect(interruptions).toEqual([true, false]);
    });

    it("stays interrupted if the webview needs a gesture, until resume() is called", async () => {
      const { context, handler, interruptions } = setup();
      handler.appendSegment(silence(1));
      context.resumeShouldFail = true;

      context.setState("interrupted");
      await flush();
      expect(interruptions).toEqual([true]);

      context.resumeShouldFail = false;
      await handler.resume();
      expect(interruptions).toEqual([true, false]);
    });

    it("reports an interruption once, not on every state change", async () => {
      const { context, handler, interruptions } = setup();
      handler.appendSegment(silence(1));
      context.resumeShouldFail = true;

      context.setState("suspended");
      context.setState("interrupted");
      context.setState("suspended");
      await flush();

      expect(interruptions).toEqual([true]);
    });
  });

  describe("output latency", () => {
    // The first segment starts 0.05 s after the context time at which it was appended.
    it("reports what has reached the speakers, not the context clock", () => {
      const { context, handler } = setup();
      handler.appendSegment(silence(2));
      context.baseLatency = 0;

      context.currentTime = 1.05;
      expect(handler.playedSeconds).toBeCloseTo(1, 5);

      context.outputLatency = 0.2;
      expect(handler.playedSeconds).toBeCloseTo(0.8, 5);
    });

    it("falls back to baseLatency when outputLatency is missing", () => {
      const { context, handler } = setup();
      handler.appendSegment(silence(2));
      context.outputLatency = undefined;
      context.baseLatency = 0.01;

      context.currentTime = 1.05;
      expect(handler.latencySeconds).toBe(0.01);
      expect(handler.playedSeconds).toBeCloseTo(0.99, 5);
    });

    it("never goes below zero or past the scheduled audio", () => {
      const { context, handler } = setup();
      handler.appendSegment(silence(1));
      context.outputLatency = 0.3;

      context.currentTime = 0.1;
      expect(handler.playedSeconds).toBe(0);

      context.currentTime = 99;
      expect(handler.playedSeconds).toBeCloseTo(1, 5);
    });

    it("is zero before there is a context", () => {
      expect(new WebAudioHandler().latencySeconds).toBe(0);
    });
  });

  describe("readWaveform", () => {
    /** Reads one frame with the analyser at `level` and the clock at `time`. */
    const readAt = (
      { context, handler }: ReturnType<typeof setup>,
      time: number,
      level: number,
    ): number => {
      context.currentTime = time;
      context.analysers[0].level = level;
      const target = new Uint8Array(4);
      handler.readWaveform(target);
      return target[0];
    };

    it("shows the audio from `latencySeconds` ago, with silence until then", () => {
      const parts = setup();
      parts.handler.appendSegment(silence(5));
      parts.context.baseLatency = 0;
      // Times are exact binary fractions so the comparison against `now - latency` has no rounding error.
      parts.context.outputLatency = 0.25;

      expect(readAt(parts, 0, 200)).toBe(128);
      expect(readAt(parts, 0.125, 210)).toBe(128);
      expect(readAt(parts, 0.25, 220)).toBe(200);
      expect(readAt(parts, 0.375, 230)).toBe(210);
      expect(readAt(parts, 0.5, 240)).toBe(220);
    });

    it("is immediate when there is no latency", () => {
      const parts = setup();
      parts.handler.appendSegment(silence(5));
      parts.context.baseLatency = 0;

      expect(readAt(parts, 0, 200)).toBe(200);
      expect(readAt(parts, 0.1, 210)).toBe(210);
    });

    it("forgets old audio on stop()", () => {
      const parts = setup();
      parts.handler.appendSegment(silence(5));
      parts.context.baseLatency = 0;
      parts.context.outputLatency = 0.25;
      readAt(parts, 0, 200);

      parts.handler.stop();

      expect(readAt(parts, 0.25, 128)).toBe(128);
    });

    it("returns false before there is a context", () => {
      expect(new WebAudioHandler().readWaveform(new Uint8Array(4))).toBe(false);
    });
  });

  /** Three 1 s segments, starting 0.05 s, 1.05 s and 2.05 s on the context clock. Latency is zero. */
  const withThreeSeconds = () => {
    const parts = setup();
    parts.context.baseLatency = 0;
    [1, 2, 3].forEach(() => parts.handler.appendSegment(silence(1)));
    return parts;
  };

  describe("dropAfter", () => {
    it("removes audio from the cut on, and the next segment follows on from the cut", () => {
      const { context, handler } = withThreeSeconds();

      expect(handler.dropAfter(1)).toBe(true);
      expect(context.sources.map((source) => source.stopped)).toEqual([false, true, true]);
      expect(handler.leadSeconds).toBeCloseTo(1.05, 5);

      handler.appendSegment(silence(1));
      expect(context.sources[3].startedAt).toBeCloseTo(1.05, 5);
    });

    it("doesn't report the dropped audio as ended, but does when the rest finishes", () => {
      const { context, handler } = withThreeSeconds();
      let ended = 0;
      handler.onEnded = () => ended++;

      handler.dropAfter(1);
      context.sources[1].finish();
      context.sources[2].finish();
      expect(ended).toBe(0);

      context.sources[0].finish();
      expect(ended).toBe(1);
    });

    it("cuts nothing if any of that audio has already started", () => {
      const { context, handler } = withThreeSeconds();
      context.currentTime = 1.5;

      expect(handler.dropAfter(1)).toBe(false);
      expect(context.sources.every((source) => !source.stopped)).toBe(true);
    });

    it("is a no-op past the end", () => {
      const { context, handler } = withThreeSeconds();

      expect(handler.dropAfter(3)).toBe(true);
      expect(context.sources.every((source) => !source.stopped)).toBe(true);
    });
  });

  describe("skipTo", () => {
    it("plays the audio at the time now, with what follows right after it", () => {
      const { context, handler } = withThreeSeconds();
      context.currentTime = 0.2;

      expect(handler.skipTo(1)).toBe(true);

      expect(context.sources.slice(0, 3).every((source) => source.stopped)).toBe(true);
      const [second, third] = context.sources.slice(3);
      expect(second.startedAt).toBeCloseTo(0.25, 5);
      expect(second.offset).toBe(0);
      expect(third.startedAt).toBeCloseTo(1.25, 5);
    });

    it("reports the new position straight away and follows the clock from there", () => {
      const { context, handler } = withThreeSeconds();
      context.currentTime = 0.2;
      handler.skipTo(1);

      context.currentTime = 0.25;
      expect(handler.playedSeconds).toBeCloseTo(1, 5);
      context.currentTime = 0.75;
      expect(handler.playedSeconds).toBeCloseTo(1.5, 5);
      // 2 s remain after the skip, starting at 0.25 s: they end at 2.25 s, 1.5 s from now.
      expect(handler.leadSeconds).toBeCloseTo(1.5, 5);
    });

    it("can land inside a segment", () => {
      const { context, handler } = withThreeSeconds();
      context.currentTime = 0.2;

      expect(handler.skipTo(1.5)).toBe(true);

      const [first, second] = context.sources.slice(3);
      expect(first.startedAt).toBeCloseTo(0.25, 5);
      expect(first.offset).toBeCloseTo(0.5, 5);
      expect(second.startedAt).toBeCloseTo(0.75, 5);
      // 1.5 s remain after the cut, starting at 0.25 s, with the clock at 0.2 s.
      expect(handler.leadSeconds).toBeCloseTo(1.55, 5);
    });

    it("lets the next segment follow on from the end after a skip", () => {
      const { context, handler } = withThreeSeconds();
      context.currentTime = 0.2;
      handler.skipTo(1);

      handler.appendSegment(silence(1));

      // Two seconds were left after the skip, so the new segment starts 2 s after the new anchor.
      expect(context.sources.at(-1)!.startedAt).toBeCloseTo(0.25 + 2, 5);
    });

    it("can skip twice, and drop audio after a skip", () => {
      const { context, handler } = withThreeSeconds();
      context.currentTime = 0.2;
      handler.skipTo(1);
      handler.skipTo(2);

      expect(handler.playedSeconds).toBeCloseTo(2, 5);
      expect(handler.dropAfter(3)).toBe(true);
      expect(handler.leadSeconds).toBeCloseTo(1.05, 5);
    });

    it("refuses a time that isn't buffered, and changes nothing", () => {
      const { context, handler } = withThreeSeconds();

      expect(handler.skipTo(3)).toBe(false);
      expect(handler.skipTo(99)).toBe(false);
      expect(context.sources.every((source) => !source.stopped)).toBe(true);

      context.sources[0].finish();
      expect(handler.skipTo(0.5)).toBe(false);
    });

    it("refuses when nothing has been scheduled", () => {
      expect(setup().handler.skipTo(0)).toBe(false);
    });
  });

  describe("cutting audio that is playing", () => {
    const fadeGain = (context: FakeAudioContext) => context.gains[0].gain;

    it("stop() fades the sound out before stopping it, then restores the gain", () => {
      const { context, handler } = withThreeSeconds();
      context.currentTime = 0.25;

      handler.stop();

      expect(context.sources.slice(0, 3).map(({ stoppedAt }) => stoppedAt)).toEqual([0.265, 0.265, 0.265]);
      expect(fadeGain(context).events.slice(-2)).toEqual([
        { type: "ramp", value: 0, time: 0.265 },
        { type: "set", value: 1, time: 0.265 },
      ]);
    });

    it("stop() stops at once when nothing is sounding yet", () => {
      const { context, handler } = withThreeSeconds();

      handler.stop();

      expect(context.sources.every(({ stoppedAt }) => stoppedAt === 0)).toBe(true);
    });

    it("suspend() straight after stop() waits for the fade-out", async () => {
      vi.useFakeTimers();
      const { context, handler } = withThreeSeconds();
      context.currentTime = 0.2;

      handler.stop();
      const suspending = handler.suspend();
      await vi.advanceTimersByTimeAsync(10);
      expect(context.state).toBe("running");

      await vi.advanceTimersByTimeAsync(10);
      await suspending;
      expect(context.state).toBe("suspended");
      vi.useRealTimers();
    });

    it("suspend() also waits for the faded-out audio to drain through the output latency", async () => {
      vi.useFakeTimers();
      const { context, handler } = withThreeSeconds();
      context.baseLatency = 0.03;
      context.currentTime = 0.25;

      handler.stop();
      const suspending = handler.suspend();
      // The 15 ms fade is over, but it hasn't reached the speakers yet.
      await vi.advanceTimersByTimeAsync(20);
      expect(context.state).toBe("running");

      await vi.advanceTimersByTimeAsync(30);
      await suspending;
      expect(context.state).toBe("suspended");
      vi.useRealTimers();
    });

    it("skipTo() fades the old audio out and the new audio in", () => {
      const { context, handler } = withThreeSeconds();
      context.currentTime = 0.25;

      handler.skipTo(1.5);

      // Out by 0.265 s; the new audio starts at 0.3 s and is back to full by 0.315 s.
      expect(context.sources[0].stoppedAt).toBe(0.265);
      expect(fadeGain(context).events.slice(-3)).toEqual([
        { type: "ramp", value: 0, time: 0.265 },
        { type: "set", value: 0, time: 0.3 },
        { type: "ramp", value: 1, time: 0.315 },
      ]);
    });

    it("a second stop() during the fade-out doesn't bring the cut audio back", () => {
      const { context, handler } = withThreeSeconds();
      context.currentTime = 0.25;
      handler.stop();

      handler.stop();

      expect(fadeGain(context).events.slice(-2)).toEqual([
        { type: "ramp", value: 0, time: 0.265 },
        { type: "set", value: 1, time: 0.265 },
      ]);
    });

    it("resume() during the fade-out fades in only once the cut audio has stopped", async () => {
      const { context, handler } = withThreeSeconds();
      context.currentTime = 0.25;
      handler.stop();

      await handler.resume();

      // This handler has no resume fade, so the gain returns in one step, but not before the cut ends.
      expect(fadeGain(context).events.slice(-2)).toEqual([
        { type: "ramp", value: 0, time: 0.265 },
        { type: "set", value: 1, time: 0.265 },
      ]);
    });

    it("fades in after an underrun, since the audio picks up mid-waveform", () => {
      const { context, handler } = setup();
      handler.appendSegment(silence(1));
      context.sources[0].finish();
      context.currentTime = 1.5;

      handler.appendSegment(silence(1));

      expect(fadeGain(context).events.slice(-2)).toEqual([
        { type: "set", value: 0, time: 1.55 },
        { type: "ramp", value: 1, time: 1.565 },
      ]);
    });

    it("holds the output silent while suspended, so audio appended before the suspend lands isn't heard", async () => {
      const { context, handler } = setup();
      handler.appendSegment(silence(1));
      await handler.suspend();

      expect(fadeGain(context).value).toBe(0);
    });

    it("starts the context silent when a pause was requested before it existed", async () => {
      const { context, handler } = setup();
      await handler.suspend();

      handler.appendSegment(silence(1));

      expect(fadeGain(context).value).toBe(0);
    });

    it("silences an interruption and fades back in when the system runs the audio again", () => {
      const { context, handler } = setup();
      handler.appendSegment(silence(1));
      context.resumeShouldFail = true;

      context.setState("suspended");
      expect(fadeGain(context).value).toBe(0);

      context.setState("running");
      expect(fadeGain(context).events.slice(-2)).toEqual([
        { type: "set", value: 0, time: 0 },
        { type: "ramp", value: 1, time: 0.015 },
      ]);
    });

    it("skipTo() while paused leaves the fade-in to resume()", async () => {
      const { context, handler } = withThreeSeconds();
      context.currentTime = 0.2;
      await handler.suspend();
      const eventCount = fadeGain(context).events.length;

      handler.skipTo(1.5);

      expect(context.sources[0].stoppedAt).toBe(0);
      expect(fadeGain(context).events).toHaveLength(eventCount);
    });
  });

  describe("reports for the debug log", () => {
    it("outputSnapshot() says which latency figure is used", () => {
      const { context, handler } = setup();
      expect(handler.outputSnapshot().state).toBe("none");

      handler.appendSegment(silence(1));
      expect(handler.outputSnapshot()).toMatchObject({
        state: "running",
        gain: 1,
        sampleRate: 44100,
        latencyMs: { output: null, base: 10, used: "base" },
        leadSeconds: 1.05,
      });

      context.outputLatency = 0.12;
      expect(handler.outputSnapshot().latencyMs).toEqual({ output: 120, base: 10, used: "output" });
    });

    it("lastCut says whether stop() faded sounding audio or stopped it at once", () => {
      const { context, handler } = withThreeSeconds();
      handler.stop();
      expect(handler.lastCut).toEqual({ wasSounding: false, segments: 3, fadeMs: 0 });

      handler.appendSegment(silence(1));
      context.currentTime = 0.5;
      handler.stop();
      expect(handler.lastCut).toEqual({ wasSounding: true, segments: 1, fadeMs: 15 });
    });

    it("suspend() reports the fade, the drain and the gain it suspended at", async () => {
      vi.useFakeTimers();
      const { context, handler } = withThreeSeconds();
      context.baseLatency = 0.02;
      context.currentTime = 0.5;
      handler.stop();

      const suspending = handler.suspend();
      await vi.advanceTimersByTimeAsync(40);

      expect(await suspending).toMatchObject({ suspended: true, fadeMs: 15, drainMs: 20 });
      vi.useRealTimers();
    });

    it("suspend() reports that it didn't suspend when a resume came during the wait", async () => {
      vi.useFakeTimers();
      const { context, handler } = withThreeSeconds();
      context.currentTime = 0.5;
      handler.stop();

      const suspending = handler.suspend();
      void handler.resume();
      await vi.advanceTimersByTimeAsync(20);

      expect(await suspending).toMatchObject({ suspended: false });
      expect(context.state).toBe("running");
      vi.useRealTimers();
    });
  });

  describe("queued audio", () => {
    it("is true while segments are scheduled and calls onEnded when the last finishes", () => {
      const { context, handler } = setup();
      let ended = 0;
      handler.onEnded = () => ended++;
      expect(handler.hasQueuedAudio).toBe(false);

      handler.appendSegment(silence(1));
      handler.appendSegment(silence(1));
      expect(handler.hasQueuedAudio).toBe(true);

      context.sources[0].finish();
      expect(handler.hasQueuedAudio).toBe(true);
      expect(ended).toBe(0);

      context.sources[1].finish();
      expect(handler.hasQueuedAudio).toBe(false);
      expect(ended).toBe(1);
    });

    it("joins segments by frame count", () => {
      const { context, handler } = setup();
      handler.appendSegment(silence(1));
      handler.appendSegment(silence(2));

      expect(context.sources[1].startedAt! - context.sources[0].startedAt!).toBeCloseTo(1, 9);
    });

    it("stop() drops everything and clears a requested pause", async () => {
      const { context, handler } = setup();
      handler.appendSegment(silence(1));
      await handler.suspend();

      handler.stop();
      await flush();

      expect(context.sources[0].stopped).toBe(true);
      expect(handler.hasQueuedAudio).toBe(false);
      expect(context.state).toBe("running");
    });
  });

  describe("volume", () => {
    /** The second gain made is the volume; the first is the fade. */
    const volumeParam = (context: FakeAudioContext) => context.gains[1].gain;

    it("applies a volume set before the context exists, as a squared gain", () => {
      const { context, handler } = setup();
      handler.volume = 0.5;

      handler.appendSegment(silence(1));

      expect(volumeParam(context).value).toBe(0.25);
    });

    it("glides to a new volume and leaves the fade gain alone", () => {
      const { context, handler } = setup();
      handler.appendSegment(silence(1));

      handler.volume = 0;

      expect(volumeParam(context).events.at(-1)).toMatchObject({ type: "ramp", value: 0 });
      expect(context.gains[0].gain.value).toBe(1);
    });

    it("keeps the volume between 0 and 1", () => {
      const { handler } = setup();
      handler.volume = 3;
      expect(handler.volume).toBe(1);
      handler.volume = -1;
      expect(handler.volume).toBe(0);
    });
  });
});
