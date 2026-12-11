import { TimeoutError, withTimeout } from "$lib/async/withTimeout";
import { createLogger } from "$lib/debugLog/debugLog";
import { CHUNK_READ_TIMEOUT_MS } from "$lib/drive/driveTimings";
import { cdTrackBaseUrl } from "$lib/disc/cdTrackUrl";
import { DiscWatcher } from "$lib/disc/DiscWatcher.svelte";
import { tocFingerprint } from "$lib/disc/tocFingerprint";
import { SECTORS_PER_SECOND, type Toc, type Track } from "$lib/disc/types";
import { readCdTextMetadata } from "$lib/metadata/cdText/readCdText";
import { lookupDiscMetadata } from "$lib/metadata/musicBrainz";
import { revokeCoverUrl, type DiscMetadata } from "$lib/metadata/types";
import { nowPlaying as sharedNowPlaying, type NowPlayingFeed, type NowPlayingStore, type NowPlayingTrack } from "$lib/nowPlaying/nowPlaying.svelte";
import { settings } from "$lib/settings/settings.svelte";
import {
  chunkUrl,
  currentSpanIndex,
  isTroubledRead,
  nextChunkSectorCount,
  startSectorForTime,
  trackSectorCount,
  type TrackSpan,
} from "./chunks";
import { LEAD_CHECK_INTERVAL_MS, PREBUFFER_SECONDS, TARGET_LEAD_SECONDS } from "./buffering";
import { formatClock } from "./format";
import { previousStep, tracksFrom } from "./navigation";
import { int16InterleavedToChannels, measureOpening } from "./pcm";
import { isPlaybackActive, transition, type PlayerEvent, type PlayerStatus } from "./playerMachine";
import { localStorageResumeStore, resumeQueueFor, type ResumeStore } from "./resumePoint";
import { SAMPLE_RATE, WebAudioHandler } from "./WebAudioHandler";

export type { PlayerStatus } from "./playerMachine";

/**
 * The playback story (`devdocs/debug-log.md`): one info line per step the player takes, in plain words, with
 * the details of that step attached. Users send us this file when something sounds wrong.
 */
const log = createLogger("cd-player");

/** Milliseconds since `startedAt` (a `performance.now()` reading), rounded for the log. */
const msSince = (startedAt: number) => Math.round(performance.now() - startedAt);

interface Options {
  /** Does the audio scheduling. Tests pass one built on a fake `AudioContext`. */
  handler?: WebAudioHandler;
  /** Fetches one chunk by URL. Tests pass a fake. */
  fetchChunk?: (url: string) => Promise<Response>;
  /** Root of the `cd-track` protocol, which differs by platform. Defaults to what Tauri reports. */
  baseUrl?: string;
  /** Reads the disc's table of contents; defaults to the `get_toc` command. Tests pass a fake. */
  loadToc?: () => Promise<Toc>;
  /** Looks up a disc's track names and cover; defaults to MusicBrainz. Tests pass a fake. */
  loadMetadata?: (toc: Toc) => Promise<DiscMetadata>;
  /** Reads the disc's own CD-Text, `null` if it has none; the fallback when the lookup finds nothing. Tests pass a fake. */
  loadCdText?: (toc: Toc) => Promise<DiscMetadata | null>;
  /** Whether to look discs up online at all; defaults to the MusicBrainz setting. CD-Text is read either way. */
  isMetadataLookupEnabled?: () => boolean;
  /** Whether to play a disc as soon as it is ready; defaults to the autoplay setting. Tests pass a fake. */
  isAutoplayEnabled?: () => boolean;
  /** Time between checks for a new or removed disc, while nothing is playing. */
  discCheckIntervalMs?: number;
  /** Seconds of audio to hold back before a run starts sounding; defaults to `PREBUFFER_SECONDS`. */
  prebufferSeconds?: number;
  /** Called when a run is about to start, so another player sharing the handler can let go of it. */
  onBeforePlay?: () => void;
  /** Called when a disc is found, replaced or removed (`null`), so the page can show the disc instead of files. */
  onDiscChange?: (toc: Toc | null) => void;
  /** Keeps the queue and position between runs; defaults to `localStorage`, shared with `FilePlayer`. Tests pass `memoryResumeStore()`. */
  resumeStore?: ResumeStore;
  /**
   * Longest one chunk read may take before playback stops with an error. Above Rust's reader watchdog
   * (`CHUNK_READ_TIMEOUT_MS`), so Rust's own error usually arrives first; this catches a request Rust never answers.
   */
  chunkTimeoutMs?: number;
  /** Longest the metadata lookup may take; past it the disc plays with "Track N" titles. */
  metadataTimeoutMs?: number;
  /** Longest the CD-Text read may take. Below Rust's 45 s reader watchdog: a stuck drive shouldn't hold up the disc that long. */
  cdTextTimeoutMs?: number;
  /** Where the player says what it is playing; defaults to the app's shared store. Tests pass their own. */
  nowPlaying?: NowPlayingStore;
}

/** Save the resume point at most this often while playing (and whenever the track changes). */
const RESUME_SAVE_INTERVAL_SECONDS = 1;

/** Fade length for play and pause, which avoids clicks. */
const FADE_SECONDS = 0.1;

/** Bytes per CD sector of raw PCM. */
const SECTOR_BYTES = 2352;

/** Response header from the `cd-track` protocol: sectors in the chunk that were unreadable. */
const UNREADABLE_SECTORS_HEADER = "X-Unreadable-Sectors";

/**
 * The CD player: finds the disc, looks up its track names, and plays a queue of its tracks.
 *
 * Its life is one state machine (`status`, with the rules in `playerMachine.ts`): no disc, loading the
 * disc's metadata, ready, then loading, playing, buffering or paused. Every step goes through
 * `#dispatch()`, so it only happens when the state allows it. The tracks are not shown or playable until
 * the metadata lookup has finished, whether it found the disc or not.
 *
 * Playback reads sector chunks through the `cd-track` protocol and hands the PCM to a `WebAudioHandler`.
 * Audio scheduling lives in the handler so other sources (e.g. MP3 CDs) can reuse it.
 *
 * Gapless: the handler joins segments by frame count and doesn't care which track they came from, so the
 * next track is simply fetched into the same stream while the lead is still ~30 s ahead. The handler's
 * timeline runs across all tracks, so this class keeps a `TrackSpan` per track to translate it back into
 * "which track, how far in".
 */
export class CDPlayer {
  status = $state<PlayerStatus>("noDisc");
  /** The tracks of the disc in the drive, in disc order. Empty with no disc. */
  tracks = $state<Track[]>([]);
  /**
   * What MusicBrainz knows about the disc, or failing that its CD-Text (`releaseId` empty). `null` while looking,
   * with no disc, or if neither had it.
   */
  metadata = $state<DiscMetadata | null>(null);
  /** Why the lookup found nothing (not on MusicBrainz, offline, ...) when CD-Text had nothing either. Empty otherwise. */
  metadataError = $state("");
  trackNumber = $state<number | null>(null);
  /** Seconds into the current track. */
  positionSeconds = $state(0);
  error = $state("");
  /** Sectors in this run the drive couldn't read; they were played as silence (75 sectors = 1 s). */
  unreadableSectors = $state(0);
  /**
   * The playing track first, then those after it. Tracks after the first may already be fetched
   * (buffered ahead for gapless playback); `clearQueue()` and `next()` take those back out.
   */
  queue = $state<Track[]>([]);
  /** Length of the current track in seconds, for a seek bar. */
  durationSeconds = $derived(this.queue[0] ? trackSectorCount(this.queue[0]) / SECTORS_PER_SECOND : 0);
  /** True while the system has stopped the audio without being asked; press Play to continue. */
  interrupted = $state(false);

  /** Why there is no disc (no drive, empty drive), as last reported by the drive. */
  get discError(): string {
    return this.#watcher.error;
  }

  /** True while the drive is taking noticeably long to say what disc it holds (a disc spinning up). */
  get readingDisc(): boolean {
    return this.#watcher.reading;
  }

  #handler: WebAudioHandler;
  #watcher: DiscWatcher;
  #fetchChunk: (url: string) => Promise<Response>;
  #loadMetadata: (toc: Toc) => Promise<DiscMetadata>;
  #loadCdText: (toc: Toc) => Promise<DiscMetadata | null>;
  #cdTextTimeoutMs: number;
  #isMetadataLookupEnabled: () => boolean;
  #isAutoplayEnabled: () => boolean;
  #baseUrl: string;
  /** Bumped for every disc found or removed, so a lookup for an earlier disc is ignored when it finishes. */
  #discToken = 0;
  /** Bumped when buffered tracks are dropped, so a fetch loop that was reading one of them stops. */
  #fetchGeneration = 0;
  /** True once the first chunk of this run has been scheduled. */
  #startedPlaying = false;
  /** True when `status` became `paused` because of an interruption, not because the user paused. */
  #pausedByInterruption = false;
  /** Bumped by every `playQueue()` and `stop()`; an older run sees the change and abandons its work. */
  #runId = 0;
  /** Timeline position of each fetched track. `#spans[i]` belongs to `queue[i]`. */
  #spans: TrackSpan[] = [];
  /** Index in `queue` of the track being fetched (or the next to fetch). */
  #fetchIndex = 0;
  /** True while the fetch loop has tracks left to read. */
  #fetching = false;
  /**
   * Chunk reads being waited for; the watcher must not re-open the drive while any are. A count, not a flag: a
   * cancelled run's read can still be finishing when the next run's read starts, and must not clear it.
   */
  #chunkReadsInFlight = 0;
  #chunkTimeoutMs: number;
  #metadataTimeoutMs: number;
  /** Set by `resume()`: the next chunk is read even though the buffer is full, to wake the drive. */
  #wakeRead = false;
  /** Cuts short the fetch loop's current sleep. `null` when it isn't sleeping. */
  #wakeFetchLoop: (() => void) | null = null;
  /** Seconds of audio scheduled so far on the handler's timeline. */
  #scheduledSeconds = 0;
  /** True from the start of a run until `#prebufferSeconds` are buffered; the handler is held silent meanwhile. */
  #prebuffering = false;
  #prebufferSeconds: number;
  #onBeforePlay: () => void;
  #onDiscChange: (toc: Toc | null) => void;
  #resumeStore: ResumeStore;
  /** `tocFingerprint()` of the disc in the drive, stored with the resume point. */
  #discFingerprint = tocFingerprint(null);
  /** Track and position of the last save, so `#syncPosition()` doesn't write every frame. */
  #lastSaved = { trackNumber: -1, positionSeconds: -Infinity };
  /** `performance.now()` when the current run started, so the log can say how long the first audio took. */
  #runStartedAt = 0;
  #nowPlaying: NowPlayingStore;
  /** What this player gives the now playing store. One object, so setting it again is a no-op. */
  #nowPlayingFeed: NowPlayingFeed = {
    source: "cd",
    readTrack: () => (this.queue[0] ? this.#nowPlayingTrack(this.queue[0]) : null),
    readPlayback: () => ({
      status: this.status,
      positionSeconds: this.positionSeconds,
      durationSeconds: this.durationSeconds,
      canNext: this.queue.length > 1,
    }),
  };

  constructor({
    handler = new WebAudioHandler({ fadeSeconds: () => FADE_SECONDS }),
    prebufferSeconds = PREBUFFER_SECONDS,
    fetchChunk = (url) => fetch(url),
    baseUrl = cdTrackBaseUrl(),
    loadToc,
    loadMetadata = (toc) => lookupDiscMetadata(toc),
    loadCdText = (toc) => readCdTextMetadata(toc),
    isMetadataLookupEnabled = () => settings.musicBrainzEnabled,
    isAutoplayEnabled = () => settings.autoplayEnabled,
    discCheckIntervalMs,
    onBeforePlay = () => {},
    onDiscChange = () => {},
    resumeStore = localStorageResumeStore(),
    chunkTimeoutMs = CHUNK_READ_TIMEOUT_MS,
    metadataTimeoutMs = 60_000,
    cdTextTimeoutMs = 20_000,
    nowPlaying = sharedNowPlaying,
  }: Options = {}) {
    this.#nowPlaying = nowPlaying;
    this.#chunkTimeoutMs = chunkTimeoutMs;
    this.#metadataTimeoutMs = metadataTimeoutMs;
    this.#cdTextTimeoutMs = cdTextTimeoutMs;
    this.#loadCdText = loadCdText;
    this.#resumeStore = resumeStore;
    this.#handler = handler;
    this.#onBeforePlay = onBeforePlay;
    this.#onDiscChange = onDiscChange;
    this.#prebufferSeconds = prebufferSeconds;
    this.#fetchChunk = fetchChunk;
    this.#baseUrl = baseUrl;
    this.#loadMetadata = loadMetadata;
    this.#isMetadataLookupEnabled = isMetadataLookupEnabled;
    this.#isAutoplayEnabled = isAutoplayEnabled;

    // The drive is left alone while audio is being read: re-opening it would cut off reads. When paused
    // the fetch loop idles, so the watcher keeps polling (between chunk reads) to notice an eject.
    this.#watcher = new DiscWatcher({
      loadToc,
      intervalMs: discCheckIntervalMs,
      isBusy: () => this.#chunkReadsInFlight > 0 || (isPlaybackActive(this.status) && this.status !== "paused"),
      onChange: (toc) => this.#handleDiscChange(toc),
    });

    this.#claimHandler();
  }

  /**
   * Points the handler's callbacks at this player. The handler may be shared with the file player, so
   * whichever player starts a run claims it.
   */
  #claimHandler(): void {
    // Segments can run dry mid-queue on a slow read: that is buffering, and only the end once everything is fetched.
    // The end of the queue forgets the resume point, so a finished disc starts from the top next time.
    this.#handler.onEnded = () => {
      if (!this.#fetching) return this.#stop("Reached the end of the queue");
      if (!this.#dispatch({ type: "underrun" })) return;
      this.#tell("Ran out of audio, buffering", { ...this.#where(), output: this.#handler.outputSnapshot() });
    };
    this.#handler.onInterruption = (interrupted) => this.#handleInterruption(interrupted);
  }

  /**
   * Lets go of the shared handler because another player is taking it: forgets the queue and goes back to
   * `ready`, but leaves the handler alone, since it now belongs to the other player.
   */
  release(): void {
    if (!this.#dispatch({ type: "stop" })) return;
    this.#teardownPlayback({ stopHandler: false });
    this.#resumeStore.clear();
  }

  /** Starts watching the drive for a disc. */
  start(): void {
    this.#watcher.start();
  }

  /** Stops watching the drive and stops any audio. */
  destroy(): void {
    this.#watcher.stop();
    this.#teardownPlayback();
    this.#nowPlaying.clear("cd");
  }

  /** Hides the "Playback stopped" error. Only the message goes: the next play starts the same way either way. */
  dismissError(): void {
    if (!this.error) return;
    this.#tell("Playback error dismissed", { error: this.error });
    this.error = "";
  }

  /** Looks at the drive now. Does nothing while audio is active. */
  checkDisc(): Promise<void> {
    return this.#watcher.checkNow();
  }

  /** The track's name from MusicBrainz, or "Track N" if the disc wasn't found. */
  trackTitle({ number, is_audio }: Track): string {
    if (!is_audio) return "Data track";
    return this.metadata?.tracks.find((track) => track.number === number)?.title || `Track ${number}`;
  }

  /** The track's artist, falling back to the album's. Empty if the disc wasn't found. */
  trackArtist({ number }: Track): string {
    return this.metadata?.tracks.find((track) => track.number === number)?.artist || this.metadata?.artist || "";
  }

  /**
   * A disc track as the now playing store shows it, keyed by its number. It is only identified when the metadata
   * names it and has an artist: the "Track N" stand-in of a disc that wasn't found must not reach Last.fm.
   */
  #nowPlayingTrack(track: Track): NowPlayingTrack {
    const title = this.trackTitle(track);
    const artist = this.trackArtist(track);
    const isNamed = Boolean(this.metadata?.tracks.find(({ number }) => number === track.number)?.title);
    return {
      key: `cd:${track.number}`,
      title,
      artist,
      album: this.metadata?.album ?? "",
      year: this.metadata?.year ?? "",
      coverUrl: this.metadata?.coverUrl ?? null,
      trackNumber: track.number,
      isIdentified: isNamed && artist !== "",
    };
  }

  /** Fills `target` with the latest output samples (128 = silence) for a visualiser. `false` if there is no audio yet. */
  readWaveform(target: Uint8Array<ArrayBuffer>): boolean {
    return this.#handler.readWaveform(target);
  }

  /** Stops whatever is playing, then plays `track` alone from `timeSeconds`. */
  play(track: Track, timeSeconds = 0): Promise<void> {
    return this.#playQueue([track], timeSeconds, `Play track ${track.number}`);
  }

  /** Stops whatever is playing, then plays `tracks` in order, starting the first at `timeSeconds`. Data tracks are skipped. */
  playQueue(tracks: Track[], timeSeconds = 0): Promise<void> {
    return this.#playQueue(tracks, timeSeconds, "Play a queue");
  }

  /** `playQueue()`, with the reason the debug log gives for the run. */
  #playQueue(tracks: Track[], timeSeconds: number, reason: string): Promise<void> {
    return this.#start(
      tracks.filter(({ is_audio }) => is_audio),
      timeSeconds,
      reason,
    );
  }

  /** Plays `track` and every playable track after it on the disc, replacing the queue. */
  playFrom(track: Track): Promise<void> {
    return this.#playFrom(track, `Play from track ${track.number}`);
  }

  #playFrom(track: Track, reason: string): Promise<void> {
    return this.#playQueue(tracksFrom(this.tracks, track), 0, reason);
  }

  /** The play/pause button: pauses or resumes if audio is active, otherwise plays the disc from the first track. */
  playPause(): Promise<void> {
    if (isPlaybackActive(this.status)) return this.togglePause();
    return this.#playDisc("Play the disc from the top");
  }

  /** Plays the disc from its first audio track. */
  #playDisc(reason: string): Promise<void> {
    const first = this.tracks.find(({ is_audio }) => is_audio);
    return first ? this.#playFrom(first, reason) : Promise.resolve();
  }

  /** The previous button: restarts the track if it has been playing a while, otherwise plays the track before it. */
  previous(): Promise<void> {
    const step = previousStep({
      tracks: this.tracks,
      currentTrackNumber: this.trackNumber,
      positionSeconds: this.positionSeconds,
    });
    return step.kind === "play" ? this.#playFrom(step.track, `Previous track (${step.track.number})`) : this.seek(0);
  }

  /** Adds an audio track to the end of the queue, or starts it if nothing is playing. */
  enqueue(track: Track): void {
    if (!track.is_audio) return;
    if (this.status === "ready") {
      void this.play(track);
      return;
    }
    if (!isPlaybackActive(this.status)) return;
    this.queue.push(track);
    this.#tell(`Added track ${track.number} to the queue`, { queue: this.queue.map(({ number }) => number) });
    if (!this.#fetching) void this.#pump(this.#runId);
  }

  /**
   * Removes every track after the current one. Tracks already buffered are taken back out of the audio,
   * unless the next one has already started playing (then it can't be unplayed and stays).
   */
  clearQueue(): void {
    const [, nextSpan] = this.#spans;
    if (nextSpan && this.#handler.dropAfter(nextSpan.startSeconds)) {
      // The fetch loop may be partway through a buffered track; make it stop.
      this.#fetchGeneration++;
      this.#fetching = false;
      this.#spans.splice(1);
      this.queue.splice(1);
      this.#fetchIndex = this.queue.length;
      this.#scheduledSeconds = nextSpan.startSeconds;
      this.#tell("Cleared the queue", { droppedBufferedAudio: true });
      // Nothing more is coming, so don't keep waiting for a full prebuffer.
      this.#openGateIfReady();
      return;
    }
    this.queue.splice(this.#fetchIndex + 1);
    this.#tell("Cleared the queue", { droppedBufferedAudio: false });
  }

  /**
   * Skips to the next queued track. If its start is already buffered this is instant and gapless: the
   * buffered audio is re-timed to play now. Otherwise it flushes and restarts, so there is a wait for the first chunk.
   */
  next(): Promise<void> {
    const [, ...upcoming] = this.queue;
    if (upcoming.length === 0) return Promise.resolve(this.#stop("Next with nothing queued: stopped"));

    const [, nextSpan] = this.#spans;
    if (!nextSpan || !this.#handler.skipTo(nextSpan.startSeconds)) {
      return this.#start(upcoming, 0, `Next track (${upcoming[0].number}), not buffered: restarting`);
    }

    const from = this.#where();
    this.#spans.shift();
    this.queue.shift();
    this.#fetchIndex--;
    this.trackNumber = nextSpan.trackNumber;
    this.positionSeconds = nextSpan.offsetSeconds;
    this.#saveResumePoint();
    this.#tell(`Next track (${nextSpan.trackNumber}), already buffered`, {
      from,
      cut: this.#handler.lastCut,
      output: this.#handler.outputSnapshot(),
    });
    return Promise.resolve();
  }

  /**
   * Moves to `seconds` in the current track, keeping the rest of the queue. Instant if that point is
   * already buffered; otherwise the track restarts from there and waits for its first chunk.
   * A pause is kept.
   */
  seek(seconds: number): Promise<void> {
    const [current] = this.queue;
    if (!current) return Promise.resolve();

    const [span] = this.#spans;
    const targetSeconds = startSectorForTime(current, seconds) / SECTORS_PER_SECOND;
    if (span && targetSeconds >= span.offsetSeconds) {
      const timelineSeconds = span.startSeconds + targetSeconds - span.offsetSeconds;
      const bufferedEnd = this.#spans[1]?.startSeconds ?? this.#scheduledSeconds;
      if (timelineSeconds < bufferedEnd && this.#handler.skipTo(timelineSeconds)) {
        const from = this.#where();
        this.positionSeconds = targetSeconds;
        this.#saveResumePoint();
        this.#tell(`Seek to ${formatClock(targetSeconds)}, already buffered`, {
          from,
          cut: this.#handler.lastCut,
          output: this.#handler.outputSnapshot(),
        });
        return Promise.resolve();
      }
    }

    const wasPaused = this.status === "paused";
    const restarted = this.#start(this.queue.slice(), seconds, `Seek to ${formatClock(seconds)}, not buffered: restarting`);
    if (wasPaused) void this.pause();
    return restarted;
  }

  /** Stops playback and clears the queue. The disc stays, ready to play, and will start from the top next time. */
  stop(): void {
    this.#stop("Stopped");
  }

  /** `stop()`, with what the debug log says about it. */
  #stop(reason: string): void {
    if (!this.#stopKeepingResumePoint(reason)) return;
    this.#resumeStore.clear();
  }

  /** Stops playback but keeps the resume point, for a failed read (usually an eject). Returns whether it stopped. */
  #stopKeepingResumePoint(reason: string, details: Record<string, unknown> = {}): boolean {
    const run = this.#runId;
    const where = this.#where();
    if (!this.#dispatch({ type: "stop" })) return false;
    this.#teardownPlayback();
    this.#tell(reason, { ...where, ...details, cut: this.#handler.lastCut }, run);
    return true;
  }

  /** Pauses from any active state, including `loading`: the first chunk then waits, silent, until `resume()`. */
  async pause(): Promise<void> {
    if (!this.#dispatch({ type: "pause" })) return;
    this.#saveResumePoint();
    const run = this.#runId;
    const where = this.#where();
    const suspend = await this.#handler.suspend();
    this.#tell(`Paused at ${where.at}`, { ...where, suspend }, run);
  }

  async resume(): Promise<void> {
    if (this.status !== "paused") return;
    // The user pressing Play takes over from an interruption.
    this.#pausedByInterruption = false;
    this.interrupted = false;
    // Still prebuffering: the handler stays held until enough is buffered.
    if (this.#prebuffering) {
      this.#dispatch({ type: "resume", to: "loading" });
      this.#tell("Resumed while still buffering", { ...this.#where(), leadSeconds: this.#handler.outputSnapshot().leadSeconds });
      this.#wakeDrive();
      this.#openGateIfReady();
      return;
    }
    const run = this.#runId;
    const before = this.#handler.outputSnapshot();
    const resumeStartedAt = performance.now();
    const isRunning = await this.#handler.resume();
    this.#tell("Resumed", { ...this.#where(), before, resumed: isRunning, resumeMs: msSince(resumeStartedAt) }, run);
    // Something else (a new run, a stop) took over while waiting for the output.
    if (this.status !== "paused") return;
    // The output didn't start: stay paused with the "interrupted" notice. If the output comes back by
    // itself, `#handleInterruption(false)` carries on from here.
    if (!isRunning) {
      this.interrupted = true;
      this.#pausedByInterruption = true;
      return;
    }
    this.#dispatch({ type: "resume", to: this.#statusAfterPause() });
    this.#wakeDrive();
  }

  /**
   * Makes the fetch loop read from the disc now, even if the buffer is full. A long pause lets the drive spin
   * down, and the full buffer would otherwise hide that until it ran dry; reading at once spins it up while
   * the buffered audio is still playing.
   */
  #wakeDrive(): void {
    if (!this.#fetching) return;
    this.#wakeRead = true;
    this.#wakeFetchLoop?.();
  }

  /** Sleeps for `milliseconds`, or less if `#wakeDrive()` is called. */
  #sleepUnlessWoken(milliseconds: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(done, milliseconds);
      const wake = () => done();
      this.#wakeFetchLoop = wake;
      function done() {
        clearTimeout(timer);
        resolve();
      }
    }).finally(() => (this.#wakeFetchLoop = null));
  }

  togglePause(): Promise<void> {
    return this.status === "paused" ? this.resume() : this.pause();
  }

  /** Moves to the next state if the event is allowed in the current one. Returns whether it happened. */
  #dispatch(event: PlayerEvent): boolean {
    const next = transition(this.status, event);
    if (next === null) return false;
    this.status = next;
    return true;
  }

  /** A disc was found, replaced or removed. Whatever was playing or looked up belongs to the old disc. */
  #handleDiscChange(toc: Toc | null): void {
    if (this.trackNumber !== null) {
      this.#tell(toc ? "Disc changed: stopped playback" : "Disc removed: stopped playback", this.#where());
    }
    this.#teardownPlayback();
    const token = ++this.#discToken;
    revokeCoverUrl(this.metadata);
    this.metadata = null;
    this.metadataError = "";
    this.error = "";
    this.unreadableSectors = 0;
    this.#onDiscChange(toc);

    // An empty drive keeps the resume point, so the same disc put back in carries on.
    if (!toc) {
      this.tracks = [];
      this.#dispatch({ type: "discRemoved" });
      this.#nowPlaying.clear("cd");
      return;
    }
    // An audio disc takes over what is showing, as the page does (see `onDiscChange`).
    this.#nowPlaying.set(this.#nowPlayingFeed);
    // A different disc (another CD, or the MP3 disc played last) forgets it: this disc starts from the top,
    // and so does the old one if it comes back.
    this.#discFingerprint = tocFingerprint(toc);
    const saved = this.#resumeStore.load();
    if (saved?.kind !== "cd" || saved.discKey !== this.#discFingerprint) this.#resumeStore.clear();
    this.tracks = toc.tracks;
    this.#dispatch({ type: "discInserted" });
    void this.#lookUpMetadata(toc, token);
  }

  /**
   * Finds the disc's track names: MusicBrainz first, then the disc's own CD-Text (a burnt disc, or one MusicBrainz
   * doesn't have). Not finding them is not an error: the disc plays with "Track N". When the user has turned
   * lookups off nothing is sent, but CD-Text is still read, since that never leaves the machine.
   */
  async #lookUpMetadata(toc: Toc, token: number): Promise<void> {
    const online = this.#isMetadataLookupEnabled() ? await this.#lookUpOnline(toc) : { metadata: null, error: "" };
    // Only read CD-Text if this disc is still in and MusicBrainz didn't have it.
    const cdText = online.metadata || token !== this.#discToken ? null : await this.#readCdText(toc);
    const result = cdText ? { metadata: cdText, error: "" } : online;
    if (token !== this.#discToken) {
      // The disc changed while looking up, so nothing will ever show this cover.
      revokeCoverUrl(result.metadata);
      return;
    }

    // The page doesn't show why names are missing, so the reason only goes to the debug log.
    if (online.error) log.info(cdText ? "Using CD-Text for track names" : "No track names", { reason: online.error });
    this.metadata = result.metadata;
    this.metadataError = result.error;
    this.#dispatch({ type: "metadataSettled" });
    this.#resumeOrAutoplay();
  }

  /** The MusicBrainz lookup, or why it found nothing. The disc can't be played until this settles, so it may not wait forever. */
  async #lookUpOnline(toc: Toc): Promise<{ metadata: DiscMetadata | null; error: string }> {
    const lookup = this.#loadMetadata(toc);
    return withTimeout(lookup, {
      milliseconds: this.#metadataTimeoutMs,
      message: "the lookup took too long",
    }).then(
      (metadata) => ({ metadata, error: "" }),
      (reason) => {
        // A lookup that finishes after giving up has a cover nothing will show.
        if (reason instanceof TimeoutError) void lookup.then(revokeCoverUrl, () => {});
        return { metadata: null, error: reason instanceof Error ? reason.message : String(reason) };
      },
    );
  }

  /** The disc's CD-Text, or `null` if it has none, the read fails or it takes too long. */
  #readCdText(toc: Toc): Promise<DiscMetadata | null> {
    return withTimeout(this.#loadCdText(toc), {
      milliseconds: this.#cdTextTimeoutMs,
      message: "the CD-Text read took too long",
    }).catch((reason: unknown) => {
      log.info("No CD-Text", { reason: reason instanceof Error ? reason.message : String(reason) });
      return null;
    });
  }

  /** Plays the disc from the first track once it is ready (after the metadata lookup, so titles are in place). */
  #autoplayIfEnabled(): void {
    if (this.status !== "ready" || !this.#isAutoplayEnabled()) return;
    void this.#playDisc("Autoplay the disc");
  }

  /* ── Resume point ───────────────────────────────────────────────────────────────────────────── */

  /**
   * Saves the queue and position, so reopening the app or putting the same disc back in carries on from
   * here. Saved on every user step and about once a second while playing; nothing is saved on close or
   * eject, so those keep the last save (at most a second behind).
   */
  #saveResumePoint(): void {
    if (this.trackNumber === null || this.queue.length === 0) return;
    this.#lastSaved = { trackNumber: this.trackNumber, positionSeconds: this.positionSeconds };
    this.#resumeStore.save({
      kind: "cd",
      discKey: this.#discFingerprint,
      queueTrackNumbers: this.queue.map(({ number }) => number),
      positionSeconds: this.positionSeconds,
    });
  }

  /** `#saveResumePoint()` when the track changed or a second has passed since the last save. */
  #saveResumePointIfMoved(): void {
    const { trackNumber, positionSeconds } = this.#lastSaved;
    const hasMoved =
      trackNumber !== this.trackNumber || Math.abs(this.positionSeconds - positionSeconds) >= RESUME_SAVE_INTERVAL_SECONDS;
    if (hasMoved) this.#saveResumePoint();
  }

  /**
   * Once a disc is ready: carries on from the saved point if it was saved for this disc, otherwise
   * autoplays if that is on. A resumed disc only plays straight away when autoplay is on; otherwise it
   * waits, paused at the saved point, for Play. The first chunk is still read, so Play starts quickly.
   */
  #resumeOrAutoplay(): void {
    if (this.status !== "ready") return;
    const resume = resumeQueueFor({
      point: this.#resumeStore.load(),
      discKey: this.#discFingerprint,
      tracks: this.tracks,
    });
    if (!resume) return this.#autoplayIfEnabled();

    void this.#playQueue(resume.queue, resume.positionSeconds, "Carry on from the saved point");
    if (!this.#isAutoplayEnabled()) void this.pause();
  }

  /** Stops the audio and forgets the queue, without changing `status` (the caller does that). */
  #teardownPlayback({ stopHandler = true } = {}): void {
    this.#runId++;
    if (stopHandler) this.#handler.stop();
    this.#spans = [];
    this.#fetchIndex = 0;
    this.#fetching = false;
    this.#wakeRead = false;
    this.#scheduledSeconds = 0;
    this.queue = [];
    this.trackNumber = null;
    this.positionSeconds = 0;
    this.interrupted = false;
    this.#startedPlaying = false;
    this.#pausedByInterruption = false;
    this.#prebuffering = false;
  }

  /** What the player was doing before a pause, worked out from the audio rather than remembered. */
  #statusAfterPause(): "loading" | "playing" | "buffering" {
    if (this.#prebuffering) return "loading";
    if (this.#handler.hasQueuedAudio) return "playing";
    return this.#startedPlaying ? "buffering" : "loading";
  }

  /**
   * Starts the sound once enough is buffered, or once the whole queue is (a short track never reaches the
   * target). Does nothing while the user has paused: `resume()` tries again.
   */
  #openGateIfReady(): void {
    if (!this.#prebuffering || this.status === "paused" || !this.#handler.hasQueuedAudio) return;
    const isEnoughBuffered = this.#handler.leadSeconds >= this.#prebufferSeconds;
    if (!isEnoughBuffered && this.#fetching) return;

    this.#prebuffering = false;
    // What the output looked like as the sound was let out: it should be suspended at gain 0, so the fade-in starts from silence.
    const run = this.#runId;
    const leadSeconds = Number(this.#handler.leadSeconds.toFixed(2));
    const before = this.#handler.outputSnapshot();
    const resumeStartedAt = performance.now();
    void this.#handler.resume().then((resumed) =>
      this.#tell(
        "Buffered enough: playing",
        {
          leadSeconds,
          sinceStartMs: msSince(this.#runStartedAt),
          before,
          resumed,
          resumeMs: msSince(resumeStartedAt),
        },
        run,
      ),
    );
    this.#markPlaying();
  }

  #markPlaying(): void {
    this.#startedPlaying = true;
    const wasBuffering = this.status === "buffering";
    if (this.#dispatch({ type: "chunkArrived" }) && wasBuffering) {
      this.#tell("Audio flowing again", { ...this.#where(), leadSeconds: this.#handler.outputSnapshot().leadSeconds });
    }
  }

  /* ── Debug log ──────────────────────────────────────────────────────────────────────────────── */

  /** Writes one step of the playback story, tagged with its run so the lines of one run can be followed. */
  #tell(message: string, details: Record<string, unknown> = {}, run = this.#runId): void {
    log.info(message, { run, ...details });
  }

  /** Where playback is, for the log: the track and position, as `m:ss`. */
  #where(): { track: number | null; at: string } {
    return { track: this.trackNumber, at: formatClock(this.positionSeconds) };
  }

  /** Pauses (and later resumes) when the system stops and restarts the audio, without touching a user's own pause. */
  #handleInterruption(interrupted: boolean): void {
    this.interrupted = interrupted;
    this.#tell(interrupted ? "The system stopped the audio" : "The system started the audio again", {
      ...this.#where(),
      status: this.status,
    });

    if (interrupted) {
      if (this.status !== "playing" && this.status !== "buffering") return;
      this.#pausedByInterruption = true;
      this.#dispatch({ type: "pause" });
      return;
    }
    if (this.#pausedByInterruption && this.status === "paused") {
      this.#dispatch({ type: "resume", to: this.#statusAfterPause() });
    }
    this.#pausedByInterruption = false;
  }

  /** Starts a run: stops what is playing and plays `tracks` from `timeSeconds`. `reason` opens the run in the debug log. */
  #start(tracks: Track[], timeSeconds: number, reason: string): Promise<void> {
    const [first] = tracks;
    if (!first) {
      this.#stop(`${reason}: no audio tracks, stopped`);
      return Promise.resolve();
    }
    // Not allowed until a disc is there and its metadata has settled.
    if (transition(this.status, { type: "play" }) === null) return Promise.resolve();

    const wasPlaying = this.trackNumber === null ? null : this.#where();
    this.#onBeforePlay();
    this.#nowPlaying.set(this.#nowPlayingFeed);
    this.#claimHandler();
    this.#teardownPlayback();
    const runId = this.#runId;
    this.#runStartedAt = performance.now();
    this.#tell(reason, {
      queue: tracks.map(({ number }) => number),
      from: formatClock(timeSeconds),
      wasPlaying,
      cut: this.#handler.lastCut,
      output: this.#handler.outputSnapshot(),
    });
    const startSector = startSectorForTime(first, timeSeconds);
    this.error = "";
    this.unreadableSectors = 0;
    this.queue = tracks;
    this.trackNumber = first.number;
    this.positionSeconds = startSector / SECTORS_PER_SECOND;
    this.#saveResumePoint();
    this.#dispatch({ type: "play" });
    // Hold the audio silent until the prebuffer is full.
    this.#prebuffering = true;
    void this.#handler
      .suspend()
      .then((suspend) => this.#tell("Holding the audio silent while buffering", { suspend }, runId));
    this.#trackPosition(runId);
    return this.#pump(runId, startSector);
  }

  /** Fetches every queued track in order, picking up tracks added while it runs. Reports failures in `error`. */
  #pump(runId: number, firstStartSector = 0): Promise<void> {
    // The loop is abandoned if the run ends or buffered tracks are dropped under it.
    const generation = this.#fetchGeneration;
    const isCancelled = () => runId !== this.#runId || generation !== this.#fetchGeneration;

    return this.#fetchQueue(isCancelled, firstStartSector).catch((reason) => {
      if (isCancelled()) return;
      this.error = String(reason);
      this.#stopKeepingResumePoint("Stopped: reading the disc failed", { error: this.error });
      // A failed read usually means the disc was ejected: look at the drive straight away.
      void this.checkDisc();
    });
  }

  async #fetchQueue(isCancelled: () => boolean, firstStartSector: number): Promise<void> {
    this.#fetching = true;
    let startSector = firstStartSector;

    while (!isCancelled() && this.queue[this.#fetchIndex]) {
      await this.#fetchTrack(this.queue[this.#fetchIndex], startSector, isCancelled);
      if (isCancelled()) return;
      this.#fetchIndex++;
      startSector = 0;
    }
    if (isCancelled()) return;
    this.#fetching = false;
    this.#openGateIfReady();
  }

  /**
   * Fetches one chunk and its body, waiting at most `#chunkTimeoutMs`. A timeout throws, which `#pump` turns into
   * "Playback stopped" and a fresh look at the drive.
   */
  #readChunk(url: string): Promise<{ response: Response; body: ArrayBuffer }> {
    this.#chunkReadsInFlight++;
    const read = this.#fetchChunk(url).then(async (response) => ({ response, body: await response.arrayBuffer() }));
    return withTimeout(read, { milliseconds: this.#chunkTimeoutMs, message: "the drive is not responding" })
      .catch((reason: unknown) => {
        if (reason instanceof TimeoutError) log.warn("Chunk read timed out", { url, timeoutMs: this.#chunkTimeoutMs });
        throw reason;
      })
      .finally(() => this.#chunkReadsInFlight--);
  }

  /** Reads one track's chunks and schedules them, topping the lead up to `TARGET_LEAD_SECONDS`. */
  async #fetchTrack(track: Track, startSector: number, isCancelled: () => boolean): Promise<void> {
    const totalSectors = trackSectorCount(track);
    let cursorSector = startSector;
    // Only the very first chunk of a run is short; later tracks already have a lead to hide a slow read.
    let isFirstChunk = this.#spans.length === 0;

    while (cursorSector < totalSectors) {
      // Wait while the lead is full, or paused (the lead isn't shrinking then). A resume skips the full-lead wait once.
      while (this.status === "paused" || (this.#handler.leadSeconds >= TARGET_LEAD_SECONDS && !this.#wakeRead)) {
        await this.#sleepUnlessWoken(LEAD_CHECK_INTERVAL_MS);
        if (isCancelled()) return;
      }
      this.#wakeRead = false;

      const sectorCount = nextChunkSectorCount(track, cursorSector, isFirstChunk);
      const readStartedAt = performance.now();
      const { response, body } = await this.#readChunk(chunkUrl(this.#baseUrl, track.number, cursorSector, sectorCount));
      if (isCancelled()) return;
      if (!response.ok) throw new Error(`${response.status}: ${new TextDecoder().decode(body)}`);

      const sectorsRead = Math.floor(body.byteLength / SECTOR_BYTES);
      if (sectorsRead === 0) throw new Error("drive returned no audio");
      // The bridge has already swapped sectors it couldn't read for silence, so playback carries on.
      const unreadableSectors = Number(response.headers.get(UNREADABLE_SECTORS_HEADER)) || 0;
      this.unreadableSectors += unreadableSectors;
      const readMs = msSince(readStartedAt);
      // The first chunk has its own line (and its time includes spinning up).
      if (isFirstChunk) this.#tellFirstAudio(track, cursorSector, body, { readMs, unreadableSectors });
      else if (isTroubledRead({ readMs, sectorsRead, unreadableSectors })) {
        this.#tellTroubledRead(track, cursorSector, sectorsRead, { readMs, unreadableSectors });
      }

      // Record where this track starts on the timeline before its first chunk is scheduled.
      if (cursorSector === startSector) {
        this.#spans.push({
          trackNumber: track.number,
          startSeconds: this.#scheduledSeconds,
          offsetSeconds: startSector / SECTORS_PER_SECOND,
        });
      }
      this.#handler.appendSegment(body);
      this.#scheduledSeconds += sectorsRead / SECTORS_PER_SECOND;
      cursorSector += sectorsRead;
      if (this.#prebuffering) this.#openGateIfReady();
      else this.#markPlaying();
      isFirstChunk = false;
    }
  }

  /**
   * Logs the run's first chunk, with how loud its opening is and its largest jump between samples. A scratch
   * read from the disc shows up there; one made by the audio output doesn't. Runs once per run, not per chunk.
   */
  #tellFirstAudio(track: Track, startSector: number, pcm: ArrayBuffer, read: { readMs: number; unreadableSectors: number }): void {
    this.#tell("First audio read from the disc", {
      track: track.number,
      from: formatClock(startSector / SECTORS_PER_SECOND),
      ...read,
      sinceStartMs: msSince(this.#runStartedAt),
      opening: measureOpening({ channels: int16InterleavedToChannels(pcm), sampleRate: SAMPLE_RATE }),
    });
  }

  /**
   * Logs a chunk the drive struggled with (see `isTroubledRead`): sectors sent as silence, or a slow read that
   * usually means retries over a scratch. Chunks are read up to `TARGET_LEAD_SECONDS` before they are heard, so
   * the line says where in the track the chunk is and about how soon it plays, to match it with a skip heard later.
   */
  #tellTroubledRead(
    track: Track,
    startSector: number,
    sectorsRead: number,
    read: { readMs: number; unreadableSectors: number },
  ): void {
    // Measured before the chunk is appended: the audio ahead of it.
    const playsInSeconds = Number(this.#handler.leadSeconds.toFixed(1));
    this.#tell(read.unreadableSectors > 0 ? "Chunk had unreadable sectors, sent as silence" : "Chunk read was slow", {
      track: track.number,
      from: formatClock(startSector / SECTORS_PER_SECOND),
      to: formatClock((startSector + sectorsRead) / SECTORS_PER_SECOND),
      ...read,
      playsInSeconds,
    });
  }

  /** Updates the current track and `positionSeconds` each frame for the life of this run. */
  #trackPosition(runId: number): void {
    const tick = () => {
      if (runId !== this.#runId) return;
      if (this.status === "playing" || this.status === "buffering") this.#syncPosition();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  #syncPosition(): void {
    const timelineSeconds = this.#handler.playedSeconds;

    // Drop tracks that have finished playing so `queue[0]` is always the current one.
    const finishedCount = currentSpanIndex(this.#spans, timelineSeconds);
    if (finishedCount > 0) {
      this.#spans.splice(0, finishedCount);
      this.queue.splice(0, finishedCount);
      this.#fetchIndex -= finishedCount;
    }

    const [span] = this.#spans;
    if (!span) return;
    if (finishedCount > 0) this.#tell(`Now playing track ${span.trackNumber}`, { previous: this.trackNumber });
    this.trackNumber = span.trackNumber;
    // A skip lands within a frame of a track start; don't show a position before the track's own start.
    this.positionSeconds = Math.max(span.offsetSeconds, timelineSeconds - span.startSeconds + span.offsetSeconds);
    this.#saveResumePointIfMoved();
  }
}
