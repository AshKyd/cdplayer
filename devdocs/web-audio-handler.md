# WebAudioHandler

> **These are development notes, not user documentation.** They explain how CD Player is built, for people working on its code. To download CD Player or get help with it, visit [cdplayer.app](https://cdplayer.app/).

Schedules PCM segments back to back on the Web Audio clock. It knows nothing about CDs, sectors or files, so any source can feed it (CD now, MP3 CDs later).

## Files

- `src/lib/playback/WebAudioHandler.ts`: the class.
- `src/lib/playback/outputStallDetector.ts`: `OutputStallDetector`, which spots the output clock standing still while playing.
- `src/lib/playback/pcm.ts`: `int16InterleavedToChannels()`, 16-bit interleaved stereo to two `Float32Array`s.
- `src/lib/playback/FakeAudioContext.testing.ts`: a fake `AudioContext` for tests.

## API

- `new WebAudioHandler({ createContext, fadeSeconds, resumeTimeoutMs, now })`: optional. `now` is the wall clock in ms for stall checks (default `performance.now()`). `resumeTimeoutMs` (default 3000) is how long `resume()` waits for the context to start. `createContext` makes the `AudioContext`; tests pass a fake. `fadeSeconds` returns the fade length in seconds, read on each pause/resume; default 0 (no fade).
- `appendSegment(pcm: ArrayBuffer)`: queues headerless 16-bit, 44.1 kHz, stereo PCM after what is already scheduled.
- `appendBuffer(buffer: AudioBuffer)`: queues already-decoded 44.1 kHz audio (any channel count) after what is already scheduled. Throws for another sample rate. `appendSegment()` builds a buffer and calls this.
- `leadSeconds`: audio scheduled but not yet played, on the context clock.
- `playedSeconds`: time heard since the first segment, i.e. what has reached the speakers. Holds while suspended.
- `latencySeconds`: output latency: `outputLatency`, or `baseLatency` if that is missing or zero, or 0.
- `hasQueuedAudio`: true while a scheduled segment hasn't finished.
- `dropAfter(timelineSeconds): boolean`: removes the audio that starts at or after that time and rewinds, so the next `appendSegment()` follows on from the cut. Returns `false`, cutting nothing, if any of that audio has already started.
- `skipTo(timelineSeconds): boolean`: jumps playback to that time, which must be inside audio still scheduled. Returns `false`, changing nothing, if it isn't (before the earliest segment still held, or past the end).
- Times for `dropAfter`/`skipTo` are on the timeline: the same clock as `playedSeconds`.
- `suspend()` / `resume()`: pause and resume the `AudioContext`. Scheduled sources are kept. All sources play through one `GainNode`. With a fade, `suspend()` ramps the gain to 0, waits, then suspends (only if audio is playing; skipped if `resume()` or `stop()` came during the fade). `resume()` ramps the gain from 0 to 1 and resolves `true` once the context runs. WebKit can leave `AudioContext.resume()` unsettled while the output is gone, so after `resumeTimeoutMs` (or if it rejects) a context that isn't running counts as an interruption: `onInterruption(true)`, and `resume()` resolves `false`. If the output comes back later, the `running` state change reports `onInterruption(false)`.
- `volume`: the user's volume, 0 to 1 (default 1), clamped. It drives a second `GainNode` after the analyser, so fades never overwrite it and the visualiser sees the music at full size. The gain is the volume squared (`volumeToGain()`), so the slider's travel sounds even. A change glides over 50 ms to avoid crackle. It can be set before the context exists. It is written to the debug log once it has stayed put for a second.
- `stop()`: stops and drops all sources, clears a requested pause and resets the clock. Audio that is sounding fades out first (see Behaviour).
- `readWaveform(target)`: fills `target` with output samples (bytes, 128 = silence) from an `AnalyserNode` placed after the gain (`WAVEFORM_SAMPLES` = 2048), delayed by `latencySeconds` so a visualiser matches what is heard (Bluetooth can be 150 to 300 ms late). Silence until that much time has passed. Returns `false` before the first segment. Frozen while suspended. `stop()` and `skipTo()` clear the stored snapshots.
- `outputSnapshot()`: the output's state now, for the debug log: context `state` (`none` before it exists), fade `gain`, `sampleRate`, `latencyMs` (`output` and `base` as reported, `null` when missing, and which one is `used`), and `leadSeconds`.
- `lastCut`: what the last `stop()` or `skipTo()` cut: `wasSounding` (faded out) or not (stopped at once), `segments`, `fadeMs`.
- `suspend()` resolves a `SuspendReport`: `suspended` (false when a `resume()` or `stop()` overtook it), `fadeMs` and `drainMs` (the fade and output latency it waited for), `waitedMs` (wall clock), `gainAtSuspend` (the fade gain just before it was held at 0) and `settleMs` (how long `AudioContext.suspend()` took).
- `onEnded`: callback set by the owner. Called when no scheduled source is left. The handler is shared by `CDPlayer` and `FilePlayer`; whichever starts a run sets these callbacks.
- `onInterruption(interrupted)`: callback set by the owner. `true` when the system stops the audio without being asked, `false` when it runs again.

## Behaviour

- The `AudioContext` is created lazily at 44100 Hz, so the browser does not resample.
- Each segment starts at `baseTime + scheduledFrames / sampleRate`. Frames are counted as integers, never by summing `buffer.duration`.
- If playback catches up with the schedule (underrun), the next segment re-anchors `baseTime`. `playedSeconds` stays continuous.
- Because it only counts frames, segments from different tracks or sources join with no gap. Track boundaries are the caller's business: `playedSeconds` is one timeline across everything appended.
- Each segment is kept (its `AudioBuffer`, and where it starts in frames from the anchor) until it ends, then released, so memory stays flat.
- `dropAfter()` stops the segments from the cut on, which is possible because audio that hasn't started can be stopped. It reports nothing as ended for them. `scheduledFrames` goes back to where the first dropped segment started.
- `skipTo()` stops every segment, then schedules the ones from the cut on again from their same buffers: the segment containing the cut starts partway in (the `offset` argument of `start()`), the rest keep their distance after it. A new anchor is set at now plus 50 ms, and the timeline is set to the requested time, so `playedSeconds` jumps there. No audio is fetched or converted again.
- `stop()` and `skipTo()` never cut sounding audio dead: a cut mid-waveform clicks, and on macOS the click can stay in the output buffer and be heard as a short scratch at the start of the next track. If any segment has started and the context is running, the gain ramps to 0 over `CUT_FADE_SECONDS` (15 ms) and the segments are stopped when the ramp ends. Otherwise they stop at once. After `stop()` the gain goes back to 1 when the ramp ends; after `skipTo()` the new audio fades in over 15 ms from the new anchor (not while pausing or paused, as `resume()` fades in then). The 50 ms anchor delay is longer than the fade, so old and new audio never overlap.
- `suspend()` waits for a cut's fade-out still under way before suspending. Players call `stop()` then `suspend()` when starting a new run; suspending part-way would freeze the fade and let the old audio finish unfaded on the next resume.
- After a fade (its own or a cut's), `suspend()` also waits `latencySeconds` so the faded audio drains to the speakers. Audio is rendered ahead of the speakers, and suspending stops the output with that much still in its buffer; it plays when the context resumes. Without the wait, the end of the old track was heard as a short scratch at the start of the next one on macOS.
- Nothing raises the gain while a cut is fading out: every gain change (a second `stop()`, `resume()`, a pause) keeps the fade-out and starts from silence when it ends.
- `suspend()` holds the gain at 0 while suspended. `context.suspend()` takes a moment to land, and a new run appends its first audio straight after asking for it, so that audio stays silent until `resume()` fades it in. A context created while a pause is requested starts at gain 0 for the same reason.
- After an underrun the next segment fades in over 15 ms, since it picks up mid-waveform. Not while pausing or paused: `resume()` fades in then.
- An interruption sets the gain to 0. When the system runs the context again, it fades in over the pause fade (at least 15 ms).
- `dropAfter()` doesn't fade: it only stops audio that hasn't started.
- A requested pause is remembered. `suspend()` before the first segment works: the context is created already suspended. `resume()` and `stop()` clear it. A context made outside a user gesture can start suspended, so a new context is also told to resume unless a pause was requested.
- Interruptions come from the context's `statechange` event. A state other than `running` that was not requested (`suspended`, or WebKit's `interrupted`) is an interruption: the handler reports it once, then calls `context.resume()`. If that works the state returns to `running` and it reports recovery. If the webview refuses (it needs a user gesture), the owner's `resume()` from a click does it.
- Debug log (`[web-audio]`): "Audio output created" with an `outputSnapshot()`; every context state change, at debug when the handler asked for it and at info ("changed by the system") when it didn't. The players log everything else, using the reports above.
- Output stalls: every 250 ms while playing (running, not pausing, audio scheduled), `currentTime` is compared with the wall clock. The context clock only moves as the output takes audio, so if it falls behind by 50 ms or more and then moves again, the output stopped and the audio was heard late, as a pause. That is logged at warn as "Audio output stalled while playing", with `stallMs`, `overSeconds`, `playedSeconds` and an `outputSnapshot()`. An underrun is not a stall (the clock keeps going; the players log it). `OutputStallDetector` compares reading by reading, so the clock's step size (one reading behind, the next ahead) and slow drift between the device and wall clocks are not counted.
- `playedSeconds` subtracts `latencySeconds` from the context clock, because audio scheduled at time `t` reaches the speakers at `t + latency`. It is read on every call, so a change of output device is picked up. `leadSeconds` does not, since it is about buffering, not what is heard.

## Limits

- 44.1 kHz input only. `appendSegment()` takes stereo PCM; `appendBuffer()` takes any channel count.
- Conversion runs on the main thread.
- `onEnded` also fires after an underrun. The owner decides if that is the real end.
- Audio that is already playing can't be unplayed, so `dropAfter()` refuses if any of the audio to drop has started.
- `skipTo()` can't go back to audio that has finished (its segment is gone), or to audio not yet appended. The owner restarts the source for those.
- `outputLatency` may be missing in WebKit; `baseLatency` understates the delay on Bluetooth.
- `readWaveform()` keeps one snapshot per call, so its delay is accurate to the caller's poll interval (about 33 ms at 30 fps).
- The context follows the system default output device. It is not re-pointed at a new device.
- Interruption recovery is untested on real hardware.
- Stall checks only see the output clock stopping. A dropout below Web Audio where the clock keeps going (a Bluetooth link losing packets, a render glitch that skips audio) is not seen. A stall is logged when it ends, so one that never ends shows as an interruption instead.
- When an underrun starts, the audio still stops dead: the handler doesn't know a segment is the last one until nothing follows it. The system also cuts audio dead when it interrupts it.
