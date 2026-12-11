import { TimeoutError, withTimeout } from "$lib/async/withTimeout";
import { createLogger } from "$lib/debugLog/debugLog";
import { keyValueDiscMetadataStore, type CachedFileMetadata, type DiscMetadataStore } from "$lib/files/discMetadataCache";
import { pickTrackInfo, readFileTags, type FileTag } from "$lib/files/fileMetadata";
import { applyTags, createFileTrack, type FileTrack } from "$lib/files/fileTrack";
import { nowPlaying as sharedNowPlaying, type NowPlayingFeed, type NowPlayingStore, type NowPlayingTrack } from "$lib/nowPlaying/nowPlaying.svelte";
import type { FileDecoder } from "$lib/files/FileDecoder";
import { openRustFileDecoder } from "$lib/files/RustFileDecoder";
import type { Problem } from "$lib/notifications/notifications.svelte";
import { LEAD_CHECK_INTERVAL_MS, PREBUFFER_SECONDS, TARGET_LEAD_SECONDS } from "./buffering";
import { currentSpanIndex, type TrackSpan } from "./chunks";
import { formatClock } from "./format";
import { RESTART_THRESHOLD_SECONDS } from "./navigation";
import { measureOpening } from "./pcm";
import { localStorageResumeStore, resumeFileFor, type ResumeStore } from "./resumePoint";
import { SAMPLE_RATE, WebAudioHandler } from "./WebAudioHandler";

/**
 * - `idle`: nothing playing. The playlist may still hold files.
 * - `loading`: playing was asked for; waiting for the first audio.
 * - `playing`.
 * - `buffering`: playing, but the audio ran out before the next piece was decoded.
 * - `paused`: by the user, or by the system interrupting the audio.
 */
export type FilePlayerStatus = "idle" | "loading" | "playing" | "buffering" | "paused";

/** A file the player opened and how fast its data is read, so the drive it is on can be slowed to suit it. */
export interface FileReadRate {
  path: string;
  bytesPerSecond: number;
}

interface Options {
  /** Does the audio scheduling. Shared with the CD player in the app; tests pass one built on a fake `AudioContext`. */
  handler?: WebAudioHandler;
  /** Opens a file for streaming decode. Tests pass a fake. */
  openDecoder?: (path: string) => Promise<FileDecoder>;
  /** Reads every tag in a file (resolving to none if it can't). Tests pass a fake. */
  readTags?: (path: string) => Promise<FileTag[]>;
  /** Seconds of audio to hold back before a run starts sounding; defaults to `PREBUFFER_SECONDS`. */
  prebufferSeconds?: number;
  /** Seconds of audio to keep scheduled ahead; defaults to `TARGET_LEAD_SECONDS`. */
  leadSeconds?: number;
  /** Called when a run is about to start, so another player sharing the handler can let go of it. */
  onBeforePlay?: () => void;
  /** Called with a file that couldn't be played, or a warning about one. The page shows it as a toast. */
  onProblem?: (problem: Problem) => void;
  /** Called each time a file is opened with its data rate, so the page can slow the drive it is on down to suit. */
  onReadRate?: (rate: FileReadRate) => void;
  /** Keeps an MP3 disc's place between runs; defaults to `localStorage`, shared with `CDPlayer`. Tests pass `memoryResumeStore()`. */
  resumeStore?: ResumeStore;
  /** Keeps the last MP3 disc's tags and lengths between runs; defaults to IndexedDB. Tests pass `memoryDiscMetadataStore()`. */
  metadataStore?: DiscMetadataStore;
  /** Longest one file's tags may take to read; past it the file keeps its name as its title. */
  tagsTimeoutMs?: number;
  /** Where the player says what it is playing; defaults to the app's shared store. Tests pass their own. */
  nowPlaying?: NowPlayingStore;
}

/**
 * Includes the playback story (`devdocs/debug-log.md`): one info line per step the player takes, in plain words,
 * with the details of that step attached. Files are named by their place in the playlist, not their path.
 */
const log = createLogger("file-player");

/** Milliseconds since `startedAt` (a `performance.now()` reading), rounded for the log. */
const msSince = (startedAt: number) => Math.round(performance.now() - startedAt);

/** Longest the metadata cache may take to answer before the tags are read from the files instead. */
const METADATA_CACHE_TIMEOUT_MS = 3000;

/** Save the resume point at most this often while playing (and whenever the file changes). */
const RESUME_SAVE_INTERVAL_SECONDS = 1;

/** Fade length for play and pause, which avoids clicks. */
const FADE_SECONDS = 0.1;


/** Data rate assumed for a file that doesn't say how long it is: a little over CD audio, the most a disc file needs. */
const FALLBACK_BYTES_PER_SECOND = 200_000;

/** A file's data rate from its size and length, for `FileReadRate`. */
const bytesPerSecondOf = ({ sizeBytes = 0, durationSeconds }: FileDecoder): number =>
  sizeBytes > 0 && durationSeconds > 0 ? sizeBytes / durationSeconds : FALLBACK_BYTES_PER_SECOND;
const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const isActiveStatus = (status: FilePlayerStatus) => status !== "idle";

/**
 * A file as the now playing store shows it. Keyed by its full path. It only counts as identified with both a title
 * tag and an artist tag: without a title tag `title` is the file name, which Last.fm shouldn't get.
 */
const fileNowPlayingTrack = ({ path, title, artist, album, year, trackNumber, tags }: FileTrack): NowPlayingTrack => ({
  key: path,
  title,
  artist: artist ?? "",
  album: album ?? "",
  year: year ?? "",
  coverUrl: null,
  trackNumber: trackNumber ?? 0,
  isIdentified: Boolean(pickTrackInfo(tags).title && artist),
});

/** `Problem.key` for a file that couldn't be played, so a disc that can't be read shows one toast, not one per file. */
export const FILE_ERROR_KEY = "file-error";
/** `Problem.key` for a damaged file, so a scratched disc shows one warning at a time. */
export const DAMAGED_FILE_KEY = "file-damaged";

/**
 * Plays audio files dropped onto the app (or found on an MP3 CD), as a playlist. It is the file counterpart of `CDPlayer`: the
 * decoded audio goes through the same `WebAudioHandler`, so the visualiser and (later) gapless playback work the same way.
 *
 * Unlike the CD queue, `tracks` is the whole playlist and stays put as tracks play; `currentIndex` says
 * which is playing. Files are decoded as a stream (see `FileDecoder`), only as far ahead as `TARGET_LEAD_SECONDS`.
 * While paused the open file is closed (and reopened where it left off on resume), so the operating system
 * can unmount or eject the disc the file is on.
 * The next file is opened while the lead is still ahead, so it joins the stream without a gap. As in
 * `CDPlayer`, the handler's timeline runs across all files, so a `TrackSpan` per file (its `trackNumber` is the
 * playlist index) translates it back into "which file, how far in".
 */
export class FilePlayer {
  status = $state<FilePlayerStatus>("idle");
  /** Every file added, in play order. */
  tracks = $state<FileTrack[]>([]);
  /** Index in `tracks` of the file playing, or `null` when idle. */
  currentIndex = $state<number | null>(null);
  /** Seconds into the current file. */
  positionSeconds = $state(0);
  /** True while the system has stopped the audio without being asked; press Play to continue. */
  interrupted = $state(false);

  current = $derived(this.currentIndex === null ? null : (this.tracks[this.currentIndex] ?? null));
  /** Length of the current file in seconds, for a seek bar. */
  durationSeconds = $derived(this.current?.durationSeconds ?? 0);
  isActive = $derived(isActiveStatus(this.status));

  #handler: WebAudioHandler;
  #openDecoder: (path: string) => Promise<FileDecoder>;
  #readTags: (path: string) => Promise<FileTag[]>;
  #tagsTimeoutMs: number;
  #onBeforePlay: () => void;
  #onProblem: (problem: Problem) => void;
  #onReadRate: (rate: FileReadRate) => void;
  #prebufferSeconds: number;
  #leadSeconds: number;
  /** Bumped by every `#start()` and stop; an older run sees the change and abandons its work. */
  #runId = 0;
  /** Timeline position of each decoded file. */
  #spans: TrackSpan[] = [];
  /** Index in `tracks` of the file being decoded (or the next to decode). */
  #fetchIndex = 0;
  /** True while the decode loop has files left to read. */
  #fetching = false;
  /** Seconds of audio scheduled so far on the handler's timeline. */
  #scheduledSeconds = 0;
  /** True from the start of a run until `#prebufferSeconds` are buffered; the handler is held silent meanwhile. */
  #prebuffering = false;
  /** True while the decode loop holds an open decoder for file `#fetchIndex`. */
  #isDecoderOpen = false;
  /** Where the decode loop should move its decoder to, set by a seek in the file it is decoding. */
  #pendingSeekSeconds: number | null = null;
  #startedPlaying = false;
  /** True when `status` became `paused` because of an interruption, not because the user paused. */
  #pausedByInterruption = false;
  #resumeStore: ResumeStore;
  /** `filesDiscKey()` of the MP3 disc the playlist came from, or `null` for dropped files, which aren't resumed. */
  #discKey: string | null = null;
  /** File and position of the last save, so `#syncPosition()` doesn't write every frame. */
  #lastSaved = { index: -1, positionSeconds: -Infinity };
  #metadataStore: DiscMetadataStore;
  /**
   * True once every file on the disc has its tags (read or from the cache). Until then nothing is saved,
   * so a half-read disc is never cached as if its files had no tags.
   */
  #hasDiscMetadata = false;
  /** `performance.now()` when the current run started (or last moved its decoder), so the log can say how long the first audio took. */
  #runStartedAt = 0;
  #nowPlaying: NowPlayingStore;
  /** What this player gives the now playing store. One object, so setting it again is a no-op. */
  #nowPlayingFeed: NowPlayingFeed = {
    source: "files",
    readTrack: () => (this.current ? fileNowPlayingTrack(this.current) : null),
    readPlayback: () => ({
      status: this.status === "idle" ? "ready" : this.status,
      positionSeconds: this.positionSeconds,
      durationSeconds: this.durationSeconds,
      canNext: this.currentIndex !== null && this.currentIndex < this.tracks.length - 1,
    }),
  };

  constructor({
    handler = new WebAudioHandler({ fadeSeconds: () => FADE_SECONDS }),
    openDecoder = (path) => openRustFileDecoder(path),
    readTags = (path) => readFileTags(path),
    prebufferSeconds = PREBUFFER_SECONDS,
    leadSeconds = TARGET_LEAD_SECONDS,
    onBeforePlay = () => {},
    onProblem = () => {},
    onReadRate = () => {},
    resumeStore = localStorageResumeStore(),
    metadataStore = keyValueDiscMetadataStore(),
    tagsTimeoutMs = 10_000,
    nowPlaying = sharedNowPlaying,
  }: Options = {}) {
    this.#nowPlaying = nowPlaying;
    this.#tagsTimeoutMs = tagsTimeoutMs;
    this.#resumeStore = resumeStore;
    this.#metadataStore = metadataStore;
    this.#handler = handler;
    this.#onProblem = onProblem;
    this.#onReadRate = onReadRate;
    this.#openDecoder = openDecoder;
    this.#readTags = readTags;
    this.#prebufferSeconds = prebufferSeconds;
    this.#leadSeconds = leadSeconds;
    this.#onBeforePlay = onBeforePlay;
  }

  /** Stops any audio. */
  destroy(): void {
    this.#teardownPlayback();
    this.status = "idle";
    this.#nowPlaying.clear("files");
  }

  /** The file's title tag, or its name without the extension when it has none. */
  trackTitle({ title }: FileTrack): string {
    return title;
  }

  /** Fills `target` with the latest output samples (128 = silence) for a visualiser. `false` if there is no audio yet. */
  readWaveform(target: Uint8Array<ArrayBuffer>): boolean {
    return this.#handler.readWaveform(target);
  }

  /**
   * Adds files to the end of the playlist, and starts playing the first of them if nothing is playing
   * (unless `play` is false, which only lists them).
   */
  enqueue(paths: string[], { play = true } = {}): void {
    if (paths.length === 0) return;
    const firstNewIndex = this.tracks.length;
    // Titles show the file names first; playback never waits on tags.
    void this.#loadTags(this.#addTracks(paths));
    this.#playAdded(firstNewIndex, { play });
  }

  /** Adds files to the end of the playlist, titled from their names, and returns the new tracks. */
  #addTracks(paths: string[]): FileTrack[] {
    const newTracks = paths.map(createFileTrack);
    this.tracks.push(...newTracks);
    return newTracks;
  }

  /** Starts playing at `firstNewIndex` if idle (and `play`), or has a running decode loop pick up the added files. */
  #playAdded(firstNewIndex: number, { play }: { play: boolean }): void {
    if (this.status === "idle") {
      if (play) void this.#start(firstNewIndex, 0, `Play added files from file ${firstNewIndex + 1}`);
      return;
    }
    this.#tell("Added files to the playlist", { from: firstNewIndex + 1, to: this.tracks.length });
    if (!this.#fetching) void this.#pump(this.#runId, 0);
  }

  /**
   * Reads the tags of `files` one at a time, top to bottom, and fills them into the playlist. In series on purpose:
   * on an optical drive, reading several files at once makes the laser seek back and forth between them.
   * Tracks are found again by id because the playlist may have been cleared while the tags were being read.
   */
  #loadTags(files: readonly { id: string; path: string }[]): Promise<void> {
    return files.reduce(
      (previous, { id, path }) => previous.then(async () => this.#fillTags(id, await this.#readTagsInTime(path))),
      Promise.resolve(),
    );
  }

  /** A file's tags, or none if they take longer than `#tagsTimeoutMs`, so one stuck file doesn't hold up the rest. */
  #readTagsInTime(path: string): Promise<FileTag[]> {
    return withTimeout(this.#readTags(path), { milliseconds: this.#tagsTimeoutMs, message: "reading tags took too long" }).catch(
      (reason: unknown) => {
        log.warn("Tags not read", { path, error: String(reason) });
        return [];
      },
    );
  }

  #fillTags(id: string, tags: FileTag[]): void {
    const track = this.tracks.find((candidate) => candidate.id === id);
    if (!track || tags.length === 0) return;
    Object.assign(track, applyTags(track, tags));
  }

  /**
   * Empties the playlist and stops. Keeps the resume point: this is how an ejected MP3 disc's files are
   * dropped, and the same disc put back should carry on.
   */
  clear(): void {
    this.#stopKeepingResumePoint("Playlist cleared: stopped");
    this.tracks = [];
    this.#discKey = null;
    this.#hasDiscMetadata = false;
    // The files are gone (an MP3 disc was ejected), so nothing of this player is showing any more.
    this.#nowPlaying.clear("files");
  }

  /**
   * Replaces the playlist with an MP3 disc's files. If the last disc played was this one (same `discKey`),
   * carries on from where it was: playing if `autoplay`, otherwise paused there, waiting for Play.
   * Any other disc forgets the saved point and starts from the top (playing only if `autoplay`).
   * Tags come from the metadata cache when this was the last disc loaded, otherwise from the files.
   */
  loadDisc({ paths, discKey, autoplay }: { paths: string[]; discKey: string; autoplay: boolean }): void {
    this.clear();
    // The disc's files are showing from now on, playing or not.
    this.#nowPlaying.set(this.#nowPlayingFeed);
    this.#discKey = discKey;
    void this.#loadDiscMetadata(discKey, this.#addTracks(paths));

    const resume = resumeFileFor({ point: this.#resumeStore.load(), discKey, trackCount: this.tracks.length });
    if (!resume) {
      this.#resumeStore.clear();
      if (autoplay) void this.#start(0, 0, "Autoplay the disc");
      return;
    }
    void this.#start(resume.index, resume.positionSeconds, "Carry on from the saved point");
    if (!autoplay) void this.pause();
  }

  /** Plays the playlist from `track` on. */
  playFrom(track: FileTrack): Promise<void> {
    const index = this.tracks.findIndex(({ id }) => id === track.id);
    return index === -1 ? Promise.resolve() : this.#start(index, 0, `Play from file ${index + 1}`);
  }

  /** The play/pause button: pauses or resumes if audio is active, otherwise plays the playlist from the start. */
  playPause(): Promise<void> {
    if (this.isActive) return this.togglePause();
    return this.tracks.length > 0 ? this.#start(0, 0, "Play the playlist from the top") : Promise.resolve();
  }

  /** The previous button: restarts the file if it has been playing a while, otherwise plays the one before it. */
  previous(): Promise<void> {
    const index = this.currentIndex;
    if (index === null) return Promise.resolve();
    if (this.positionSeconds > RESTART_THRESHOLD_SECONDS || index === 0) return this.seek(0);
    return this.#start(index - 1, 0, `Previous file (${index})`);
  }

  /**
   * Skips to the next file. If its start is already buffered this is instant and gapless: the buffered
   * audio is re-timed to play now. Otherwise it restarts, so there is a wait for the first audio.
   */
  next(): Promise<void> {
    const index = this.currentIndex;
    if (index === null) return Promise.resolve();
    const nextIndex = index + 1;
    if (!this.tracks[nextIndex]) return Promise.resolve(this.#stop("Next with nothing after: stopped"));

    const nextSpan = this.#spans.find(({ trackNumber }) => trackNumber === nextIndex);
    if (!nextSpan || !this.#handler.skipTo(nextSpan.startSeconds)) {
      return this.#start(nextIndex, 0, `Next file (${nextIndex + 1}), not buffered: restarting`);
    }

    const from = this.#where();
    this.currentIndex = nextIndex;
    this.positionSeconds = nextSpan.offsetSeconds;
    this.#saveResumePoint();
    this.#tell(`Next file (${nextIndex + 1}), already buffered`, {
      from,
      cut: this.#handler.lastCut,
      output: this.#handler.outputSnapshot(),
    });
    return Promise.resolve();
  }

  /**
   * Moves to `seconds` in the current file. Instant if that point is already buffered; otherwise the file
   * is reopened at that point and waits for its first audio. A pause is kept.
   */
  seek(seconds: number): Promise<void> {
    const index = this.currentIndex;
    if (index === null) return Promise.resolve();

    const spanIndex = this.#spans.findLastIndex(({ trackNumber }) => trackNumber === index);
    const span = this.#spans[spanIndex];
    if (span && seconds >= span.offsetSeconds) {
      const timelineSeconds = span.startSeconds + seconds - span.offsetSeconds;
      const bufferedEnd = this.#spans[spanIndex + 1]?.startSeconds ?? this.#scheduledSeconds;
      if (timelineSeconds < bufferedEnd && this.#handler.skipTo(timelineSeconds)) {
        const from = this.#where();
        this.positionSeconds = seconds;
        this.#saveResumePoint();
        this.#tell(`Seek to ${formatClock(seconds)}, already buffered`, {
          from,
          cut: this.#handler.lastCut,
          output: this.#handler.outputSnapshot(),
        });
        return Promise.resolve();
      }
    }

    // The decoder for this file is still open: move it rather than reopening and parsing the file again.
    if (this.#isDecoderOpen && this.#fetchIndex === index) {
      this.#seekInPlace(seconds);
      return Promise.resolve();
    }

    const wasPaused = this.status === "paused";
    const restarted = this.#start(index, seconds, `Seek to ${formatClock(seconds)}, not buffered: reopening the file`);
    if (wasPaused) void this.pause();
    return restarted;
  }

  /**
   * Clears what is scheduled and has the decode loop move its open decoder to `seconds`, then refill the
   * prebuffer. The loop applies it once its current `read()` has returned, since a decoder can't be moved mid-read.
   */
  #seekInPlace(seconds: number): void {
    const from = this.#where();
    this.#handler.stop();
    this.#runStartedAt = performance.now();
    this.#tell(`Seek to ${formatClock(seconds)}, not buffered: moving the open file`, {
      from,
      cut: this.#handler.lastCut,
      output: this.#handler.outputSnapshot(),
    });
    this.#spans = [];
    this.#scheduledSeconds = 0;
    this.#startedPlaying = false;
    this.#prebuffering = true;
    this.#pendingSeekSeconds = seconds;
    this.positionSeconds = seconds;
    this.#saveResumePoint();
    // A pause is kept; otherwise it is loading again until the prebuffer is full.
    if (this.status !== "paused") this.status = "loading";
    this.#holdWhileBuffering();
  }

  /** Stops playback. The playlist stays, and an MP3 disc will start from the top next time. */
  stop(): void {
    this.#stop("Stopped");
  }

  /** `stop()`, with what the debug log says about it. */
  #stop(reason: string): void {
    if (!this.#stopKeepingResumePoint(reason)) return;
    this.#forgetResumePoint();
  }

  /** Stops playback but keeps the resume point. Returns whether anything was playing. */
  #stopKeepingResumePoint(reason: string): boolean {
    if (!this.isActive) return false;
    const run = this.#runId;
    const where = this.#where();
    this.#teardownPlayback();
    this.status = "idle";
    this.#tell(reason, { ...where, cut: this.#handler.lastCut }, run);
    return true;
  }

  /**
   * Lets go of the shared handler because another player is taking it: stops like `stop()` but leaves the
   * handler alone, since it now belongs to the other player.
   */
  release(): void {
    if (!this.isActive) return;
    this.#teardownPlayback({ stopHandler: false });
    this.status = "idle";
    this.#forgetResumePoint();
  }

  /** Pauses from any active state, including `loading`: the first audio then waits, silent, until `resume()`. */
  async pause(): Promise<void> {
    if (this.status !== "loading" && this.status !== "playing" && this.status !== "buffering") return;
    this.status = "paused";
    this.#saveResumePoint();
    const run = this.#runId;
    const where = this.#where();
    const suspend = await this.#handler.suspend();
    this.#tell(`Paused at ${where.at}`, { ...where, suspend }, run);
  }

  /* ── Metadata cache ─────────────────────────────────────────────────────────────────────────── */

  /**
   * Fills a disc's tags and lengths from the cache, or reads the tags from the files and caches them.
   * Only the last disc is cached, so a disc that isn't it is read and then takes its place.
   * Matched by playlist index: `discKey` includes the files' paths in order, so the same key means the same files.
   */
  async #loadDiscMetadata(discKey: string, tracks: FileTrack[]): Promise<void> {
    const isStillThisDisc = () => this.#discKey === discKey && this.tracks[0]?.id === tracks[0]?.id;
    // A cache that doesn't answer is a cache miss: the tags are read from the files instead.
    const cached = await withTimeout(this.#metadataStore.load(discKey), {
      milliseconds: METADATA_CACHE_TIMEOUT_MS,
      message: "the metadata cache took too long",
    }).catch(() => null);
    if (!isStillThisDisc()) return;

    if (cached?.length === tracks.length) {
      tracks.forEach(({ id }, index) => this.#fillCachedMetadata(id, cached[index]));
      this.#hasDiscMetadata = true;
      return;
    }

    await this.#loadTags(tracks);
    if (!isStillThisDisc()) return;
    this.#hasDiscMetadata = true;
    this.#saveDiscMetadata();
  }

  #fillCachedMetadata(id: string, { tags, durationSeconds }: CachedFileMetadata): void {
    this.#fillTags(id, tags);
    const track = this.tracks.find((candidate) => candidate.id === id);
    // A file opened while the cache was being read already has its real length.
    if (track && track.durationSeconds === 0) track.durationSeconds = durationSeconds;
  }

  /** Caches the disc's tags and lengths, once every file's tags are in. Dropped files are never cached. */
  #saveDiscMetadata(): void {
    if (this.#discKey === null || !this.#hasDiscMetadata) return;
    const files = this.tracks.map(({ tags, durationSeconds }) => ({ tags, durationSeconds }));
    void this.#metadataStore.save(this.#discKey, files).catch(() => {});
  }

  /* ── Resume point ───────────────────────────────────────────────────────────────────────────── */

  /**
   * Saves the file and position, for an MP3 disc's playlist only. Saved on every user step and about once a
   * second while playing; nothing is saved on close or eject, so those keep the last save.
   */
  #saveResumePoint(): void {
    if (this.#discKey === null || this.currentIndex === null) return;
    this.#lastSaved = { index: this.currentIndex, positionSeconds: this.positionSeconds };
    this.#resumeStore.save({
      kind: "files",
      discKey: this.#discKey,
      index: this.currentIndex,
      positionSeconds: this.positionSeconds,
    });
  }

  /** `#saveResumePoint()` when the file changed or a second has passed since the last save. */
  #saveResumePointIfMoved(): void {
    const { index, positionSeconds } = this.#lastSaved;
    const hasMoved =
      index !== this.currentIndex || Math.abs(this.positionSeconds - positionSeconds) >= RESUME_SAVE_INTERVAL_SECONDS;
    if (hasMoved) this.#saveResumePoint();
  }

  /** Clears the saved point, but only if this playlist owns it: stopping dropped files leaves a disc's point alone. */
  #forgetResumePoint(): void {
    if (this.#discKey !== null) this.#resumeStore.clear();
  }

  async resume(): Promise<void> {
    if (this.status !== "paused") return;
    // The user pressing Play takes over from an interruption.
    this.#pausedByInterruption = false;
    this.interrupted = false;
    // Still prebuffering: the handler stays held until enough is buffered.
    if (this.#prebuffering) {
      this.status = "loading";
      this.#tell("Resumed while still buffering", { ...this.#where(), leadSeconds: this.#handler.outputSnapshot().leadSeconds });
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
    this.status = this.#statusAfterPause();
  }

  togglePause(): Promise<void> {
    return this.status === "paused" ? this.resume() : this.pause();
  }

  /** The handler's callbacks point at this player while it runs, since the handler may be shared. */
  #claimHandler(): void {
    // Segments can run dry mid-playlist on a slow decode: that is buffering, and only the end once everything is decoded.
    // Only the last file finishing counts as the end of the disc. Audio running out earlier means the rest
    // failed to decode, usually because the disc was ejected, so the point is kept for when it comes back.
    this.#handler.onEnded = () => {
      if (!this.#fetching) {
        const isLastFile = this.currentIndex === this.tracks.length - 1;
        if (isLastFile) return this.#stop("Reached the end of the playlist");
        return void this.#stopKeepingResumePoint("Stopped: the audio ran out before the last file (disc ejected?)");
      }
      if (this.status !== "playing") return;
      this.status = "buffering";
      this.#tell("Ran out of audio, buffering", { ...this.#where(), output: this.#handler.outputSnapshot() });
    };
    this.#handler.onInterruption = (interrupted) => this.#handleInterruption(interrupted);
  }

  /** Forgets the run, without changing `status` (the caller does that). */
  #teardownPlayback({ stopHandler = true } = {}): void {
    this.#runId++;
    if (stopHandler) this.#handler.stop();
    this.#spans = [];
    this.#fetchIndex = 0;
    this.#fetching = false;
    this.#scheduledSeconds = 0;
    this.currentIndex = null;
    this.positionSeconds = 0;
    this.interrupted = false;
    this.#startedPlaying = false;
    this.#pausedByInterruption = false;
    this.#prebuffering = false;
    this.#isDecoderOpen = false;
    this.#pendingSeekSeconds = null;
  }

  /** What the player was doing before a pause, worked out from the audio rather than remembered. */
  #statusAfterPause(): "loading" | "playing" | "buffering" {
    if (this.#prebuffering) return "loading";
    if (this.#handler.hasQueuedAudio) return "playing";
    return this.#startedPlaying ? "buffering" : "loading";
  }

  /**
   * Starts the sound once enough is buffered, or once the whole playlist is (a short file never reaches the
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
    if (this.status === "buffering") {
      this.#tell("Audio flowing again", { ...this.#where(), leadSeconds: this.#handler.outputSnapshot().leadSeconds });
    }
    if (this.status === "loading" || this.status === "buffering") this.status = "playing";
  }

  /** Holds the audio silent until the prebuffer is full, and logs how the hold went. */
  #holdWhileBuffering(): void {
    const run = this.#runId;
    void this.#handler
      .suspend()
      .then((suspend) => this.#tell("Holding the audio silent while buffering", { suspend }, run));
  }

  /* ── Debug log ──────────────────────────────────────────────────────────────────────────────── */

  /** Writes one step of the playback story, tagged with its run so the lines of one run can be followed. */
  #tell(message: string, details: Record<string, unknown> = {}, run = this.#runId): void {
    log.info(message, { run, ...details });
  }

  /** Where playback is, for the log: the file's place in the playlist (from 1) and the position, as `m:ss`. */
  #where(): { file: number | null; at: string } {
    return { file: this.currentIndex === null ? null : this.currentIndex + 1, at: formatClock(this.positionSeconds) };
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
      this.status = "paused";
      return;
    }
    if (this.#pausedByInterruption && this.status === "paused") this.status = this.#statusAfterPause();
    this.#pausedByInterruption = false;
  }

  /** Plays the playlist from file `index`, starting it `timeSeconds` in. `reason` opens the run in the debug log. */
  #start(index: number, timeSeconds: number, reason: string): Promise<void> {
    if (!this.tracks[index]) return Promise.resolve();

    const wasPlaying = this.currentIndex === null ? null : this.#where();
    this.#onBeforePlay();
    this.#nowPlaying.set(this.#nowPlayingFeed);
    this.#claimHandler();
    this.#teardownPlayback();
    const runId = this.#runId;
    this.#runStartedAt = performance.now();
    this.#tell(reason, {
      file: index + 1,
      of: this.tracks.length,
      from: formatClock(timeSeconds),
      wasPlaying,
      cut: this.#handler.lastCut,
      output: this.#handler.outputSnapshot(),
    });
    this.currentIndex = index;
    this.#fetchIndex = index;
    this.positionSeconds = timeSeconds;
    this.#saveResumePoint();
    this.status = "loading";
    // Hold the audio silent until the prebuffer is full.
    this.#prebuffering = true;
    this.#holdWhileBuffering();
    this.#trackPosition(runId);
    return this.#pump(runId, timeSeconds);
  }

  /** Decodes every file from `#fetchIndex` on, picking up files added while it runs. */
  async #pump(runId: number, firstOffsetSeconds: number): Promise<void> {
    const isCancelled = () => runId !== this.#runId;
    this.#fetching = true;
    let offsetSeconds = firstOffsetSeconds;

    while (!isCancelled() && this.tracks[this.#fetchIndex]) {
      const track = this.tracks[this.#fetchIndex];
      // One bad file is skipped; the rest of the playlist carries on.
      await this.#decodeTrack(this.#fetchIndex, offsetSeconds, isCancelled).catch((reason) => {
        if (isCancelled()) return;
        this.#onProblem({
          variant: "error",
          title: `Couldn't play ${track.title}`,
          message: reason instanceof Error ? reason.message : String(reason),
          key: FILE_ERROR_KEY,
        });
      });
      if (isCancelled()) return;
      this.#fetchIndex++;
      offsetSeconds = 0;
    }
    if (isCancelled()) return;

    this.#fetching = false;
    // Nothing could be decoded at all (every file failed): there is nothing to wait for.
    if (!this.#handler.hasQueuedAudio) return void this.#stopKeepingResumePoint("Stopped: no file could be decoded");
    this.#openGateIfReady();
  }

  /**
   * Decodes one file and schedules it, topping the lead up to `#leadSeconds`. While paused the file is closed,
   * so a disc it is on can be ejected; it is reopened where it left off when playing resumes.
   */
  async #decodeTrack(index: number, offsetSeconds: number, isCancelled: () => boolean): Promise<void> {
    const track = this.tracks[index];
    // Said once per file: a badly damaged one would otherwise warn on every chunk.
    let hasWarnedOfDamage = false;
    /** Seconds into the file that the next read returns; where a reopened decoder is moved to. */
    let decodedSeconds = offsetSeconds;
    let isFirstBuffer = true;
    let decoder: FileDecoder | null = null;

    /** Opens the file at `decodedSeconds`; `null` if the run was cancelled meanwhile. */
    const openDecoder = async (): Promise<FileDecoder | null> => {
      const opened = await this.#openDecoder(track.path);
      if (isCancelled()) {
        opened.close();
        return null;
      }
      // A length learned for the first time is cached, so the track list shows it next time too.
      const isNewLength = track.durationSeconds !== opened.durationSeconds;
      track.durationSeconds = opened.durationSeconds;
      // Sent on every open (a new file, or a reopen after a pause); the drive controller ignores rates it already covers.
      this.#onReadRate({ path: track.path, bytesPerSecond: bytesPerSecondOf(opened) });
      if (isNewLength) this.#saveDiscMetadata();
      opened.onDamagedAudio = (damagedPackets) => {
        if (hasWarnedOfDamage) return;
        hasWarnedOfDamage = true;
        this.#onProblem({
          variant: "warning",
          title: `${track.title} is damaged`,
          message: `Some audio couldn't be decoded and was skipped (${damagedPackets} packet${damagedPackets === 1 ? "" : "s"} so far).`,
          key: DAMAGED_FILE_KEY,
        });
      };
      if (decodedSeconds > 0) opened.seek(decodedSeconds);
      this.#isDecoderOpen = true;
      return opened;
    };

    /**
     * An open or read that took too long pauses rather than failing the file: a slow disc is usually only slow,
     * and skipping would lose the rest of the file. Pausing closes the file, and Play reopens it where it stopped.
     * Returns `null`; other errors are passed on.
     */
    const pauseForSlowRead = (reason: unknown): null => {
      if (!(reason instanceof TimeoutError)) throw reason;
      if (isCancelled()) return null;
      this.#tell("Paused: the file took too long to read", { file: index + 1, at: formatClock(decodedSeconds), error: reason.message });
      void this.pause();
      this.#onProblem({
        variant: "warning",
        title: `Paused ${track.title}`,
        message: "The disc took too long to read. Press Play to try again.",
        key: FILE_ERROR_KEY,
      });
      return null;
    };

    try {
      // A slow open leaves `decoder` null and the player paused; the loop reopens it on Play.
      decoder = await openDecoder().catch(pauseForSlowRead);
      if (isCancelled()) return;

      while (!isCancelled()) {
        // Wait while the lead is full, or paused (the lead isn't shrinking then).
        while (this.status === "paused" || this.#handler.leadSeconds >= this.#leadSeconds) {
          // Pausing lets go of the file, so the disc it is on can be ejected.
          if (this.status === "paused" && decoder) {
            decoder.close();
            decoder = null;
            this.#isDecoderOpen = false;
          }
          await sleep(LEAD_CHECK_INTERVAL_MS);
          if (isCancelled()) return;
        }

        if (!decoder) {
          // A seek made while paused wins over where the file was left.
          if (this.#pendingSeekSeconds !== null) {
            offsetSeconds = decodedSeconds = this.#pendingSeekSeconds;
            this.#pendingSeekSeconds = null;
            isFirstBuffer = true;
          }
          decoder = await openDecoder().catch(pauseForSlowRead);
          if (isCancelled()) return;
          if (!decoder) continue;
        }

        const read = await decoder.read().then((buffer) => ({ buffer }), pauseForSlowRead);
        if (isCancelled()) return;
        // Timed out and paused: the wait above closes the file until Play.
        if (!read) continue;
        const { buffer } = read;

        // A seek arrived during the read: that buffer is from the old position, so drop it and move there.
        if (this.#pendingSeekSeconds !== null) {
          offsetSeconds = decodedSeconds = this.#pendingSeekSeconds;
          this.#pendingSeekSeconds = null;
          decoder.seek(offsetSeconds);
          isFirstBuffer = true;
          continue;
        }
        if (!buffer) return;

        // Record where this file starts on the timeline before its first buffer is scheduled.
        if (isFirstBuffer) {
          // No spans yet: this is the run's first audio (or the first after an in-place seek).
          if (this.#spans.length === 0) this.#tellFirstAudio(index, offsetSeconds, buffer);
          this.#spans.push({ trackNumber: index, startSeconds: this.#scheduledSeconds, offsetSeconds });
          isFirstBuffer = false;
        }
        this.#handler.appendBuffer(buffer);
        const bufferSeconds = buffer.length / SAMPLE_RATE;
        this.#scheduledSeconds += bufferSeconds;
        decodedSeconds += bufferSeconds;
        if (this.#prebuffering) this.#openGateIfReady();
        else this.#markPlaying();
      }
    } finally {
      // A cancelled run finishes late, after a new run may have opened its own decoder; leave that run's flag alone.
      if (!isCancelled()) this.#isDecoderOpen = false;
      decoder?.close();
    }
  }

  /**
   * Logs the run's first decoded audio, with how loud its opening is and its largest jump between samples. A
   * scratch in the decoded data shows up there; one made by the audio output doesn't. Once per run.
   */
  #tellFirstAudio(index: number, offsetSeconds: number, buffer: AudioBuffer): void {
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel));
    this.#tell("First audio decoded", {
      file: index + 1,
      from: formatClock(offsetSeconds),
      sinceStartMs: msSince(this.#runStartedAt),
      opening: measureOpening({ channels, sampleRate: buffer.sampleRate }),
    });
  }

  /** Updates the current file and `positionSeconds` each frame for the life of this run. */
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
    const span = this.#spans[currentSpanIndex(this.#spans, timelineSeconds)];
    if (!span) return;
    if (span.trackNumber !== this.currentIndex) {
      this.#tell(`Now playing file ${span.trackNumber + 1}`, {
        previous: this.currentIndex === null ? null : this.currentIndex + 1,
      });
    }
    this.currentIndex = span.trackNumber;
    // A skip lands within a frame of a file start; don't show a position before the file's own start.
    this.positionSeconds = Math.max(span.offsetSeconds, timelineSeconds - span.startSeconds + span.offsetSeconds);
    this.#saveResumePointIfMoved();
  }
}
