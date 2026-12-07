import { withTimeout } from "../async/withTimeout";
import { createLogger } from "../debugLog/debugLog";
import { OutputStallDetector } from "./outputStallDetector";
import { int16InterleavedToChannels } from "./pcm";

/** CD sample rate. The context is created at this rate so the browser never resamples chunk by chunk. */
export const SAMPLE_RATE = 44100;

/** Small start delay so the first segment is scheduled in the future, not at a time already passed. */
const START_DELAY_SECONDS = 0.05;

/** Samples in one waveform snapshot (the analyser's FFT size). About 46 ms of audio at 44.1 kHz. */
export const WAVEFORM_SAMPLES = 2048;

/**
 * Audio that is cut while it plays (a track change, a skip, a stop) fades out over this long first, and audio
 * that starts mid-track fades in over it. Stopping a waveform mid-swing clicks, and on macOS that click can be
 * left in the output buffer and heard as a short scratch at the start of the next track. Short enough not to be heard as a fade.
 */
const CUT_FADE_SECONDS = 0.015;

/** A volume change glides over this long, so dragging the slider doesn't crackle ("zipper" noise). */
const VOLUME_GLIDE_SECONDS = 0.05;

/** How long the volume must stay put before it is written to the debug log, so a scroll logs once. */
const VOLUME_LOG_DELAY_MS = 1000;

/** How often the output clock is compared with the wall clock to spot a stall (`OutputStallDetector`). */
const STALL_CHECK_INTERVAL_MS = 250;

/**
 * Turns the user's linear volume (0 to 1) into a gain. Loudness is heard roughly logarithmically, so a
 * straight line would put nearly all of the audible change in the bottom of the slider. Squaring spreads it out.
 */
export const volumeToGain = (volume: number): number => Math.min(Math.max(volume, 0), 1) ** 2;

interface Options {
  /** Makes the `AudioContext`. Tests pass a fake. */
  createContext?: () => AudioContext;
  /** Length in seconds of the fade when pausing and resuming, read each time. 0 is no fade (the default; the players pass 0.1). */
  fadeSeconds?: () => number;
  /** Longest `resume()` waits for the context to start before treating it as an interruption. */
  resumeTimeoutMs?: number;
  /** The wall clock in milliseconds, for spotting output stalls. Defaults to `performance.now()`; tests pass their own. */
  now?: () => number;
}

const log = createLogger("web-audio");

const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/** One scheduled piece of audio. Segments are back to back, in order of `startFrame`. */
interface Segment {
  source: AudioBufferSourceNode;
  /** Kept so the segment can be scheduled again at another time (`skipTo`). */
  buffer: AudioBuffer;
  /** Frames at the start of `buffer` that are skipped. Non-zero only for the segment `skipTo` lands inside. */
  offsetFrames: number;
  /** Frames that play. */
  frames: number;
  /** Frames from the anchor (`#baseTime`) to where this segment starts. */
  startFrame: number;
}

// ---- Reports for the debug log ----
// The players attach these to their own log lines, so each step of playback is one line with its details.

/** Where the output latency figure came from: the real `outputLatency`, the `baseLatency` fallback, or neither. */
export type LatencySource = "output" | "base" | "none";

/** The output's state at a moment, for the debug log (`outputSnapshot()`). */
export interface OutputSnapshot {
  /** The context's state, or `none` before the first segment made it. */
  state: AudioContextState | "none";
  /** The fade gain (0 to 1), not the user's volume. */
  gain: number;
  sampleRate: number;
  /** Both latency figures as reported (`null` when missing), and which one `latencySeconds` uses. */
  latencyMs: { output: number | null; base: number | null; used: LatencySource };
  leadSeconds: number;
}

/** What the last `stop()` or `skipTo()` cut (`lastCut`). */
export interface CutReport {
  /** True if audio was playing, so it faded out; false if it stopped at once. */
  wasSounding: boolean;
  segments: number;
  fadeMs: number;
}

/** How a `suspend()` went. */
export interface SuspendReport {
  /** False when a `resume()` or `stop()` came during the wait, so the context was left running. */
  suspended: boolean;
  /** Fade (a pause's own, or a cut's) still to run when `suspend()` was called. */
  fadeMs: number;
  /** Time added after the fade for it to reach the speakers (the output latency). */
  drainMs: number;
  /** Wall-clock time spent waiting for the fade and drain. */
  waitedMs: number;
  /** The fade gain just before the output was held at 0: near 0 when the fade completed. */
  gainAtSuspend: number;
  /** Wall-clock time `AudioContext.suspend()` took to settle. */
  settleMs: number;
}

/** Rounds for the log, so lines stay short and readable. */
const roundTo = (value: number, places: number) => Number(value.toFixed(places));
const toMs = (seconds: number) => roundTo(seconds * 1000, 1);

/** A latency figure if the webview gave a usable one, otherwise `null`. */
const usableLatency = (seconds: number | undefined) =>
  seconds !== undefined && Number.isFinite(seconds) && seconds > 0 ? seconds : null;

/**
 * Schedules PCM segments back to back on a Web Audio clock. It knows nothing about where the audio
 * comes from (CD sectors, audio files), so any source can feed it.
 *
 * Each segment starts at `baseTime + startFrame / sampleRate`. Frames are counted as integers rather
 * than summing `buffer.duration`, which would drift and open gaps between segments.
 *
 * Times given to `dropAfter` and `skipTo` are on the "timeline": seconds of audio since the first segment,
 * continuing across underruns. It is the same clock as `playedSeconds`.
 */
export class WebAudioHandler {
  /** Called once every scheduled segment has finished playing. */
  onEnded: () => void = () => {};
  /**
   * Called with `true` when the system stops the audio without being asked (sleep, an output device
   * change) and with `false` when it runs again. The handler tries to resume by itself; if the webview
   * needs a user gesture first, the owner's `resume()` from a click does it.
   */
  onInterruption: (interrupted: boolean) => void = () => {};

  #createContext: () => AudioContext;
  #fadeSeconds: () => number;
  #resumeTimeoutMs: number;
  #now: () => number;
  #stallDetector = new OutputStallDetector();
  #context: AudioContext | null = null;
  /** Every segment plays through this, so a pause or resume can fade the whole output. */
  #gain: GainNode | null = null;
  /** Taps the output for `readWaveform()`. */
  #analyser: AnalyserNode | null = null;
  /**
   * The user's volume. After the analyser, so the visualiser shows the music at full size whatever the
   * volume, and kept apart from `#gain` so a fade never overwrites it.
   */
  #volumeGain: GainNode | null = null;
  #volume = 1;
  #volumeLogTimer: ReturnType<typeof setTimeout> | undefined;
  /** Recent analyser snapshots by context time, oldest first, so `readWaveform()` can show what is being heard now. */
  #waveformHistory: Array<{ time: number; samples: Uint8Array }> = [];
  /** Bumped by `suspend()`, `resume()` and `stop()`, so a fade-out that was overtaken doesn't suspend the context. */
  #fadeToken = 0;
  /** Context time at which the last cut's fade-out (`#cutSegments`) ends. `suspend()` waits for it, so the fade isn't frozen half-way. */
  #cutEndsAt = 0;
  #segments: Segment[] = [];
  #baseTime = 0;
  #scheduledFrames = 0;
  /** Timeline seconds at `#baseTime`: audio already played before the current anchor was set. */
  #playedBeforeBase = 0;
  /** True from `suspend()` until `resume()`/`stop()`. A suspended context is only an interruption when this is false. */
  #suspendRequested = false;
  #interrupted = false;
  #lastCut: CutReport = { wasSounding: false, segments: 0, fadeMs: 0 };
  /** The context's state before the latest `statechange`, so the log can say what it changed from. */
  #lastState: AudioContextState | "none" = "none";

  constructor({
    createContext = () => new AudioContext({ sampleRate: SAMPLE_RATE }),
    fadeSeconds = () => 0,
    resumeTimeoutMs = 3000,
    now = () => performance.now(),
  }: Options = {}) {
    this.#createContext = createContext;
    this.#fadeSeconds = fadeSeconds;
    this.#resumeTimeoutMs = resumeTimeoutMs;
    this.#now = now;
  }

  #getContext(): AudioContext {
    if (this.#context) return this.#context;

    const context = this.#createContext();
    this.#context = context;
    this.#gain = context.createGain();
    // A pause requested before the first segment holds the output silent from the start: the context runs until
    // its `suspend()` lands, and audio scheduled in that window would otherwise be heard at full gain.
    if (this.#suspendRequested) this.#gain.gain.value = 0;
    // The analyser passes audio through untouched; it only lets the UI read the waveform (post-fade).
    this.#analyser = context.createAnalyser();
    this.#analyser.fftSize = WAVEFORM_SAMPLES;
    this.#volumeGain = context.createGain();
    this.#volumeGain.gain.value = volumeToGain(this.#volume);
    this.#gain.connect(this.#analyser);
    this.#analyser.connect(this.#volumeGain);
    this.#volumeGain.connect(context.destination);
    context.addEventListener("statechange", () => this.#handleStateChange(context));
    this.#lastState = context.state;
    log.info("Audio output created", { ...this.outputSnapshot(), pauseRequested: this.#suspendRequested });
    // Honour a pause requested before the first segment arrived; otherwise make sure it is running,
    // since a context made outside a user gesture can start suspended.
    void (this.#suspendRequested ? context.suspend() : context.resume()).catch(() => {});
    // Lives as long as the context (one per app); it does nothing but read two clocks unless audio is playing.
    setInterval(() => this.#checkForStall(context), STALL_CHECK_INTERVAL_MS);
    return context;
  }

  /**
   * Logs a pause in the audio that nothing else reports: the output stopped taking audio while playing, so the
   * context clock stood still (see `OutputStallDetector`). Buffering can't cause this (that logs an underrun),
   * so it points at the output: the audio device, Bluetooth, or the system being too busy to feed it.
   */
  #checkForStall(context: AudioContext): void {
    const isPlaying = context.state === "running" && !this.#suspendRequested && this.#segments.length > 0;
    if (!isPlaying) return this.#stallDetector.reset();

    const stall = this.#stallDetector.sample({ contextSeconds: context.currentTime, wallSeconds: this.#now() / 1000 });
    if (!stall) return;
    log.warn("Audio output stalled while playing", {
      ...stall,
      playedSeconds: roundTo(this.playedSeconds, 2),
      ...this.outputSnapshot(),
    });
  }

  #handleStateChange(context: AudioContext): void {
    const { state } = context;
    // Our own suspends and resumes are logged by the players as part of their steps, so they go in at debug; a
    // change nobody asked for (sleep, an output device change) is part of the story.
    const isRequested = !this.#interrupted && (state === "running" ? !this.#suspendRequested : this.#suspendRequested);
    const details = { from: this.#lastState, to: state, ...this.outputSnapshot() };
    if (isRequested) log.debug("Audio output state changed", details);
    else log.info("Audio output state changed by the system", details);
    this.#lastState = state;

    if (state === "running") {
      if (!this.#interrupted) return;
      this.#interrupted = false;
      // The system stopped the audio mid-waveform; bring it back with a fade rather than at full gain.
      this.#rampGain(context, 1, Math.max(this.#fadeSeconds(), CUT_FADE_SECONDS), 0);
      this.onInterruption(false);
      return;
    }
    if (this.#suspendRequested || state === "closed") return;

    // Silent until it runs again (the clock is stopped, so this takes effect at once), then faded back in above.
    this.#rampGain(context, 0, 0);
    if (!this.#interrupted) {
      this.#interrupted = true;
      this.onInterruption(true);
    }
    void this.#context?.resume().catch(() => {});
  }

  /** The user's volume, 0 (silent) to 1 (full). Can be set before the context exists; it applies when it is made. */
  get volume(): number {
    return this.#volume;
  }

  set volume(volume: number) {
    const next = Math.min(Math.max(volume, 0), 1);
    if (next === this.#volume) return;
    this.#volume = next;

    clearTimeout(this.#volumeLogTimer);
    this.#volumeLogTimer = setTimeout(() => log.debug("Volume set", { volume: this.#volume }), VOLUME_LOG_DELAY_MS);

    const context = this.#context;
    const param = this.#volumeGain?.gain;
    if (!context || !param) return;
    param.cancelScheduledValues(context.currentTime);
    param.setValueAtTime(param.value, context.currentTime);
    param.linearRampToValueAtTime(volumeToGain(next), context.currentTime + VOLUME_GLIDE_SECONDS);
  }

  /** True while at least one segment is scheduled and hasn't finished. */
  get hasQueuedAudio(): boolean {
    return this.#segments.length > 0;
  }

  /**
   * How long audio takes to get from the context to the speakers. `outputLatency` is the real figure
   * (large on Bluetooth) but not every webview has it; `baseLatency` is the fallback.
   */
  get latencySeconds(): number {
    return this.#latency().seconds;
  }

  #latency(): { seconds: number; source: LatencySource } {
    const output = usableLatency(this.#context?.outputLatency);
    if (output !== null) return { seconds: output, source: "output" };
    const base = usableLatency(this.#context?.baseLatency);
    if (base !== null) return { seconds: base, source: "base" };
    return { seconds: 0, source: "none" };
  }

  /** The output's state now, for the debug log. */
  outputSnapshot(): OutputSnapshot {
    const context = this.#context;
    const output = usableLatency(context?.outputLatency);
    const base = usableLatency(context?.baseLatency);
    return {
      state: context?.state ?? "none",
      gain: roundTo(this.#gain?.gain.value ?? 1, 3),
      sampleRate: context?.sampleRate ?? SAMPLE_RATE,
      latencyMs: {
        output: output === null ? null : toMs(output),
        base: base === null ? null : toMs(base),
        used: this.#latency().source,
      },
      leadSeconds: roundTo(this.leadSeconds, 2),
    };
  }

  /** What the last `stop()` or `skipTo()` cut, for the debug log. */
  get lastCut(): CutReport {
    return this.#lastCut;
  }

  /** Seconds of audio scheduled but not yet played. */
  get leadSeconds(): number {
    if (!this.#context || this.#scheduledFrames === 0) return 0;
    const scheduledEnd = this.#baseTime + this.#scheduledFrames / SAMPLE_RATE;
    return Math.max(0, scheduledEnd - this.#context.currentTime);
  }

  /**
   * Seconds heard since the first segment, i.e. what has reached the speakers, so it lags the context clock
   * by the output latency. Stays put while suspended.
   */
  get playedSeconds(): number {
    if (!this.#context || this.#scheduledFrames === 0) return 0;
    const heardTime = this.#context.currentTime - this.latencySeconds;
    const played = heardTime - this.#baseTime;
    return this.#playedBeforeBase + Math.min(Math.max(0, played), this.#scheduledFrames / SAMPLE_RATE);
  }

  /**
   * Fills `target` (up to `WAVEFORM_SAMPLES` long) with the output samples as unsigned bytes, where 128 is
   * silence, delayed by `latencySeconds` to match what is being heard. Returns `false` before any audio has
   * been scheduled.
   */
  readWaveform(target: Uint8Array<ArrayBuffer>): boolean {
    const context = this.#context;
    if (!context || !this.#analyser) return false;

    // The analyser hears the audio as it leaves the graph, but the speakers (Bluetooth especially) play it
    // `latencySeconds` later. Keep recent snapshots and hand back the one from that long ago, so the picture
    // lines up with what is heard. The audio itself is not delayed.
    const now = context.currentTime;
    const snapshot = new Uint8Array(target.length);
    this.#analyser.getByteTimeDomainData(snapshot);
    this.#waveformHistory.push({ time: now, samples: snapshot });

    const heardTime = now - this.latencySeconds;
    const lastHeardIndex = this.#waveformHistory.findLastIndex(({ time }) => time <= heardTime);
    // Keep the snapshot being shown (it stays current until a newer one is due); drop what came before it.
    // That bounds the list to about `latencySeconds` of snapshots.
    this.#waveformHistory = this.#waveformHistory.slice(Math.max(0, lastHeardIndex));

    if (lastHeardIndex < 0) target.fill(128);
    else target.set(this.#waveformHistory[0].samples);
    return true;
  }

  /** Queues headerless 16-bit/44.1 kHz stereo PCM directly after whatever is already scheduled. */
  appendSegment(pcm: ArrayBuffer): void {
    const context = this.#getContext();
    const [left, right] = int16InterleavedToChannels(pcm);
    if (left.length === 0) return;

    const buffer = context.createBuffer(2, left.length, SAMPLE_RATE);
    buffer.copyToChannel(left as Float32Array<ArrayBuffer>, 0);
    buffer.copyToChannel(right as Float32Array<ArrayBuffer>, 1);
    this.appendBuffer(buffer);
  }

  /**
   * Queues decoded audio directly after whatever is already scheduled. For sources that decode themselves
   * (files). The buffer must be at 44.1 kHz, because the timeline counts whole frames at that rate; any
   * channel count is fine.
   */
  appendBuffer(buffer: AudioBuffer): void {
    if (buffer.sampleRate !== SAMPLE_RATE) {
      throw new Error(`appendBuffer needs ${SAMPLE_RATE} Hz audio, got ${buffer.sampleRate} Hz`);
    }
    if (buffer.length === 0) return;
    const context = this.#getContext();

    // Start fresh, or re-anchor if playback caught up with the schedule (underrun).
    const nothingQueued = this.#segments.length === 0;
    if (nothingQueued) {
      // Keep already-played time so `playedSeconds` stays continuous across a re-anchor.
      this.#playedBeforeBase += this.#scheduledFrames / SAMPLE_RATE;
      this.#baseTime = context.currentTime + START_DELAY_SECONDS;
      this.#scheduledFrames = 0;
      // After an underrun the audio picks up mid-waveform, so fade it in. Not while pausing or paused (a new
      // run starts that way): `resume()` fades in then.
      if (!this.#suspendRequested) this.#fadeInAt(this.#baseTime);
    }

    this.#schedule(context, buffer, this.#scheduledFrames, 0);
    this.#scheduledFrames += buffer.length;
  }

  /**
   * Removes the audio that starts at or after `timelineSeconds` and rewinds, so the next `appendSegment`
   * follows on from the cut. Nothing is cut if any of that audio has already started (it can't be
   * unplayed), and `false` is returned. The cut should fall on a segment boundary, such as the start of a track.
   */
  dropAfter(timelineSeconds: number): boolean {
    const context = this.#context;
    if (!context) return true;

    const cutFrame = this.#frameAtTimeline(timelineSeconds);
    const dropped = this.#segments.filter(({ startFrame }) => startFrame >= cutFrame);
    if (dropped.length === 0) return true;
    if (dropped.some((segment) => this.#hasStarted(context, segment))) return false;

    dropped.forEach((segment) => this.#detach(segment));
    this.#segments = this.#segments.filter((segment) => !dropped.includes(segment));
    this.#scheduledFrames = dropped[0].startFrame;
    return true;
  }

  /**
   * Jumps playback to `timelineSeconds`, which must be inside audio that is still scheduled (not yet played
   * out, not past the end). The audio from there on is scheduled again to play now, from the same buffers,
   * so a skip within buffered audio is instant. Returns `false`, changing nothing, if that time is not buffered.
   */
  skipTo(timelineSeconds: number): boolean {
    const context = this.#context;
    if (!context || this.#segments.length === 0) return false;

    const cutFrame = this.#frameAtTimeline(timelineSeconds);
    if (cutFrame < this.#segments[0].startFrame || cutFrame >= this.#scheduledFrames) return false;

    const kept = this.#segments.filter(({ startFrame, frames }) => startFrame + frames > cutFrame);
    this.#cutSegments(context);
    this.#waveformHistory = [];

    // The audio at the cut now plays at the new anchor; everything after keeps its distance from it.
    // The anchor is after the cut's fade-out ends (START_DELAY_SECONDS > CUT_FADE_SECONDS), so the two never overlap.
    this.#baseTime = context.currentTime + START_DELAY_SECONDS;
    // It lands mid-waveform, so fade it in. Not while pausing or paused: `resume()` fades in then.
    if (!this.#suspendRequested) this.#fadeInAt(this.#baseTime);
    kept.forEach(({ buffer, startFrame, offsetFrames }) => {
      const skippedFrames = Math.max(0, cutFrame - startFrame);
      this.#schedule(context, buffer, Math.max(0, startFrame - cutFrame), offsetFrames + skippedFrames);
    });
    this.#scheduledFrames -= cutFrame;
    this.#playedBeforeBase = timelineSeconds;
    return true;
  }

  /**
   * Pauses, after fading out if audible audio is playing (a hard stop clicks). Works before the first
   * segment too: the context is then created already suspended. Resolves with a `SuspendReport` for the log.
   */
  async suspend(): Promise<SuspendReport> {
    this.#suspendRequested = true;
    const report: SuspendReport = { suspended: false, fadeMs: 0, drainMs: 0, waitedMs: 0, gainAtSuspend: 0, settleMs: 0 };
    const context = this.#context;
    // No output yet: it will be created already suspended.
    if (!context) return { ...report, suspended: true };

    const token = ++this.#fadeToken;
    const fadeSeconds = this.#fadeSeconds();
    const isRunning = context.state === "running";
    const isAudible = isRunning && this.#segments.length > 0;
    const isFading = fadeSeconds > 0 && isAudible;
    if (isFading) this.#rampGain(context, 0, fadeSeconds);

    // Wait for this fade, and for a cut's fade-out still under way (a new track suspends straight after `stop()`):
    // suspending part-way would leave the cut audio to finish, unfaded, on the next resume.
    const fadeEndsAt = Math.max(isFading ? context.currentTime + fadeSeconds : 0, this.#cutEndsAt);
    // Then let the output drain. Audio is rendered `latencySeconds` ahead of the speakers, and suspending stops the
    // output with that much still in its buffer, which plays when the context resumes (heard as a scratch at the
    // start of the next track on macOS). Waiting until the fade has reached the speakers leaves only silence there.
    const drainEndsAt = fadeEndsAt > 0 ? fadeEndsAt + this.latencySeconds : 0;
    const waitSeconds = isRunning ? drainEndsAt - context.currentTime : 0;
    if (isRunning && fadeEndsAt > context.currentTime) report.fadeMs = toMs(fadeEndsAt - context.currentTime);
    if (isRunning && fadeEndsAt > 0) report.drainMs = toMs(this.latencySeconds);

    if (waitSeconds > 0) {
      const waitStartedAt = performance.now();
      await sleep(waitSeconds * 1000);
      report.waitedMs = roundTo(performance.now() - waitStartedAt, 1);
      // Resumed or stopped during the fade: leave the context running.
      if (token !== this.#fadeToken) return report;
    }
    // Hold the output silent while suspended. `context.suspend()` takes a moment to land, and a new run appends
    // its first audio straight after asking for it; that audio must not be heard before `resume()` fades it in.
    report.gainAtSuspend = roundTo(this.#gain?.gain.value ?? 0, 3);
    this.#rampGain(context, 0, 0);
    const suspendStartedAt = performance.now();
    await context.suspend();
    report.settleMs = roundTo(performance.now() - suspendStartedAt, 1);
    return { ...report, suspended: true };
  }

  /**
   * Resumes, fading in from silence so the audio doesn't start with a click. Resolves `true` once the context
   * runs. WebKit can leave `AudioContext.resume()` unsettled while the output is gone (device removed, Bluetooth
   * dropped), so it waits at most `resumeTimeoutMs`; if the context still isn't running then, that is an
   * interruption (`onInterruption(true)`) and it resolves `false`. The context starts by itself later if the
   * output comes back, which reports `onInterruption(false)`.
   */
  async resume(): Promise<boolean> {
    this.#suspendRequested = false;
    this.#fadeToken++;
    const context = this.#context;
    if (!context) return true;

    // The clock is frozen while suspended, so the ramp set now starts when the context does.
    const startGain = context.state === "suspended" ? 0 : (this.#gain?.gain.value ?? 1);
    this.#rampGain(context, 1, this.#fadeSeconds(), startGain);
    const error = await withTimeout(context.resume(), {
      milliseconds: this.#resumeTimeoutMs,
      message: "the audio output did not start",
    }).then(
      () => null,
      (reason: unknown) => String(reason),
    );
    if (!error && context.state === "running") return true;
    // Paused or stopped again while waiting: nothing to report.
    if (this.#suspendRequested) return false;

    log.warn("Audio output did not resume", { error, state: context.state, timeoutMs: this.#resumeTimeoutMs });
    if (!this.#interrupted) {
      this.#interrupted = true;
      this.onInterruption(true);
    }
    return false;
  }

  /** Silences (with a short fade if it is sounding) and drops everything scheduled, and resets the clock for the next `appendSegment`. */
  stop(): void {
    if (this.#context) this.#cutSegments(this.#context);
    else this.#lastCut = { wasSounding: false, segments: 0, fadeMs: 0 };
    this.#waveformHistory = [];
    this.#scheduledFrames = 0;
    this.#baseTime = 0;
    this.#playedBeforeBase = 0;
    // A suspended context would delay the next play; make sure it is running again.
    this.#suspendRequested = false;
    this.#fadeToken++;
    // Full gain for the next run; `#rampGain` holds it back until a cut's fade-out has ended.
    if (this.#context) this.#rampGain(this.#context, 1, 0);
    void this.#context?.resume().catch(() => {});
  }

  /**
   * Stops and drops every scheduled segment. If any is sounding, the output fades out over `CUT_FADE_SECONDS`
   * and the segments stop when it ends; otherwise they stop at once. Returns the context time the cut audio
   * stops at, or 0 if it stopped at once.
   */
  #cutSegments(context: AudioContext): number {
    const isSounding =
      context.state === "running" && this.#segments.some((segment) => this.#hasStarted(context, segment));
    const cutAt = isSounding ? context.currentTime + CUT_FADE_SECONDS : 0;
    if (isSounding) {
      this.#rampGain(context, 0, CUT_FADE_SECONDS);
      this.#cutEndsAt = cutAt;
    }
    this.#lastCut = {
      wasSounding: isSounding,
      segments: this.#segments.length,
      fadeMs: isSounding ? toMs(CUT_FADE_SECONDS) : 0,
    };
    this.#segments.forEach((segment) => this.#detach(segment, cutAt));
    this.#segments = [];
    return cutAt;
  }

  /** Fades the output in from silence over `CUT_FADE_SECONDS`, starting at context time `time`. */
  #fadeInAt(time: number): void {
    const param = this.#gain?.gain;
    if (!param) return;
    param.setValueAtTime(0, time);
    param.linearRampToValueAtTime(1, time + CUT_FADE_SECONDS);
  }

  /**
   * Moves the output volume to `target` over `seconds` (immediately if 0), from `from` (default: where it is now).
   * A cut still fading out (`#cutSegments`) is kept and the move starts, from silence, once it ends: raising the
   * gain earlier would bring the cut audio back and end it with a click. That happens on a second `stop()`, or a
   * `resume()` or pause straight after one.
   */
  #rampGain(context: AudioContext, target: number, seconds: number, from = this.#gain?.gain.value ?? 1): void {
    const param = this.#gain?.gain;
    if (!param) return;
    const now = context.currentTime;
    param.cancelScheduledValues(now);

    const isCutPending = this.#cutEndsAt > now;
    if (isCutPending) {
      param.setValueAtTime(param.value, now);
      param.linearRampToValueAtTime(0, this.#cutEndsAt);
    }
    const startAt = isCutPending ? this.#cutEndsAt : now;
    if (seconds <= 0) {
      param.setValueAtTime(target, startAt);
      return;
    }
    param.setValueAtTime(isCutPending ? 0 : from, startAt);
    param.linearRampToValueAtTime(target, startAt + seconds);
  }

  /** Schedules `buffer` from its `offsetFrames`-th frame to start `startFrame` frames after the anchor. */
  #schedule(context: AudioContext, buffer: AudioBuffer, startFrame: number, offsetFrames: number): void {
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.#gain ?? context.destination);

    const segment: Segment = { source, buffer, offsetFrames, frames: buffer.length - offsetFrames, startFrame };
    source.onended = () => {
      this.#segments = this.#segments.filter((other) => other !== segment);
      source.disconnect();
      if (this.#segments.length === 0) this.onEnded();
    };
    source.start(this.#baseTime + startFrame / SAMPLE_RATE, offsetFrames / SAMPLE_RATE);
    this.#segments.push(segment);
  }

  /**
   * Stops a segment at context time `stopAt` (0 is now) without letting it report that it ended. A later stop
   * keeps it connected until then, so its fade-out is heard.
   */
  #detach({ source }: Segment, stopAt = 0): void {
    source.onended = stopAt > 0 ? () => source.disconnect() : null;
    source.stop(stopAt);
    if (stopAt === 0) source.disconnect();
  }

  #hasStarted(context: AudioContext, { startFrame }: Segment): boolean {
    return this.#baseTime + startFrame / SAMPLE_RATE <= context.currentTime;
  }

  /** The frame, counted from the anchor, that a timeline time falls on. */
  #frameAtTimeline(timelineSeconds: number): number {
    return Math.round((timelineSeconds - this.#playedBeforeBase) * SAMPLE_RATE);
  }
}
