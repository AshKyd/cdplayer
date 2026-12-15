import { createLogger } from "$lib/debugLog/debugLog";
import type { CDPlayer } from "$lib/playback/CDPlayer.svelte";
import type { NowPlayingStore } from "$lib/nowPlaying/nowPlaying.svelte";
import { isPlaybackActive, type PlayerStatus } from "$lib/playback/playerMachine";
import { createSilentAudio } from "./silentAudio";

/** What the system's Now Playing display should show. */
export interface NowPlayingState {
  status: PlayerStatus;
  title: string;
  artist: string;
  album: string;
  coverUrl: string | null;
  positionSeconds: number;
  durationSeconds: number;
  /** Whether a track is queued after this one, which enables the Next button. */
  canNext: boolean;
}

/** What the media keys and Now Playing buttons can ask for. */
export interface NowPlayingControls {
  /** Carry on from a pause. */
  play: () => void;
  /** Start playing from the top, when nothing has played yet (the player is `ready`). */
  start: () => void;
  pause: () => void;
  previous: () => void;
  next: () => void;
  seek: (seconds: number) => void;
  stop: () => void;
}

interface Options {
  controls: NowPlayingControls;
  /** Defaults to `navigator.mediaSession`. Tests pass a fake. */
  mediaSession?: MediaSession;
  /** The element that makes the page eligible for Now Playing. Defaults to a silent loop. */
  audio?: Pick<HTMLAudioElement, "play" | "pause" | "paused">;
  createMetadata?: (init: MediaMetadataInit) => MediaMetadata;
  /** Milliseconds, only used to tell a seek from normal playback. */
  now?: () => number;
}

/** A position further than this from where playback should be is a jump, and is reported again. */
const POSITION_DRIFT_SECONDS = 1;

const log = createLogger("media-session");

/**
 * Shows the player in the OS media controls (the macOS menubar's Now Playing, media keys, and the
 * equivalents elsewhere) using the Media Session API.
 *
 * The OS only shows pages with an HTML media element playing, and our sound comes from Web Audio, so a
 * silent `<audio>` element plays alongside as a stand-in. It carries no sound and is never used for timing.
 *
 * While the player is `ready` (something to play, nothing played yet) it is shown as paused, and the silent
 * element is started and paused straight away, so the OS sends the media keys here before the first play.
 *
 * The OS extrapolates the position itself, so it is only reported when something changes (play state,
 * track, or a seek), not on every frame.
 */
export class NowPlayingBridge {
  #controls: NowPlayingControls;
  #session: MediaSession;
  #audio: Pick<HTMLAudioElement, "play" | "pause" | "paused">;
  #createMetadata: (init: MediaMetadataInit) => MediaMetadata;
  #now: () => number;
  #metadataKey = "";
  #canNext = false;
  /** The status at the last update, so a Play key press knows whether to resume or start. */
  #status: PlayerStatus = "noDisc";
  /** What the OS was last told, only for the log. */
  #shown: MediaSessionPlaybackState = "none";
  /** Whether the silent element should be playing. A `play()` that resolves after this turned false pauses it. */
  #audioWanted = false;
  /** A `play()` on the silent element is under way. */
  #audioStarting = false;
  /** The silent element has played since the player was last shown, so the OS has registered the page. */
  #primed = false;
  /** A refused `play()` was logged; the retries aren't, until one succeeds. */
  #refusalLogged = false;
  /** What the OS was last told, so its own extrapolation can be compared with the real position. */
  #reported: { positionSeconds: number; durationSeconds: number; playing: boolean; at: number } | null = null;

  constructor({
    controls,
    mediaSession = navigator.mediaSession,
    audio = createSilentAudio(),
    createMetadata = (init) => new MediaMetadata(init),
    now = () => performance.now(),
  }: Options) {
    this.#controls = controls;
    this.#session = mediaSession;
    this.#audio = audio;
    this.#createMetadata = createMetadata;
    this.#now = now;

    this.#setHandler("play", () => {
      log.info("Media key: play", { status: this.#status });
      if (this.#status === "ready") controls.start();
      else controls.play();
    });
    this.#setHandler("pause", () => {
      log.info("Media key: pause", { status: this.#status });
      controls.pause();
    });
    this.#setHandler("stop", () => {
      log.info("Media key: stop", { status: this.#status });
      controls.stop();
    });
    this.#setHandler("previoustrack", () => {
      log.info("Media key: previous", { status: this.#status });
      controls.previous();
    });
    this.#setHandler("seekto", ({ seekTime }) => {
      if (seekTime === undefined || seekTime === null) return;
      log.info("Media key: seek", { status: this.#status, seconds: seekTime });
      controls.seek(seekTime);
    });
  }

  /** Brings the OS display in line with the player. Cheap enough to call on every position change. */
  update({ status, title, artist, album, coverUrl, positionSeconds, durationSeconds, canNext }: NowPlayingState): void {
    this.#status = status;
    const ready = status === "ready";
    if (!ready && !isPlaybackActive(status)) return this.clear();

    // Metadata
    const metadataKey = JSON.stringify([title, artist, album, coverUrl]);
    if (metadataKey !== this.#metadataKey) {
      this.#metadataKey = metadataKey;
      this.#session.metadata = this.#createMetadata({
        title,
        artist,
        album,
        artwork: coverUrl ? [{ src: coverUrl }] : [],
      });
    }

    // Play state: `ready` shows as paused, so the Play key has somewhere to go.
    const playing = !ready && status !== "paused";
    this.#show(playing ? "playing" : "paused");
    this.#syncAudio(playing);

    // Next is only offered when something is queued
    if (canNext !== this.#canNext) {
      this.#canNext = canNext;
      this.#setHandler("nexttrack", canNext ? this.#nextKey : null);
    }

    // Nothing has started while ready, so there is no position to show.
    if (ready) this.#reported = null;
    else this.#reportPosition({ positionSeconds, durationSeconds, playing });
  }

  /** Removes the player from the OS display, for when there is nothing to play. */
  clear(): void {
    this.#audioWanted = false;
    this.#primed = false;
    if (!this.#audio.paused) this.#audio.pause();
    this.#show("none");
    this.#session.metadata = null;
    this.#metadataKey = "";
    this.#reported = null;
    if (this.#canNext) this.#setHandler("nexttrack", null);
    this.#canNext = false;
  }

  #nextKey = (): void => {
    log.info("Media key: next", { status: this.#status });
    this.#controls.next();
  };

  /** Sets the OS play state, logging changes (not every update). */
  #show(state: MediaSessionPlaybackState): void {
    this.#session.playbackState = state;
    if (state === this.#shown) return;
    log.info("OS play state changed", { from: this.#shown, to: state, status: this.#status });
    this.#shown = state;
  }

  /**
   * Plays the silent element while the player plays, and pauses it otherwise. Before the first play it is started
   * and paused once anyway (primed), since the OS only registers a page whose media element has played.
   */
  #syncAudio(playing: boolean): void {
    this.#audioWanted = playing;
    if (playing) {
      if (this.#audio.paused) this.#startAudio();
    } else if (!this.#audio.paused) {
      this.#audio.pause();
    } else if (!this.#primed) {
      this.#startAudio();
    }
  }

  /** Starts the silent element. A refused `play()` (no user gesture yet) is retried on the next update. */
  #startAudio(): void {
    if (this.#audioStarting) return;
    this.#audioStarting = true;
    this.#audio
      .play()
      .then(
        () => {
          if (!this.#primed) log.info("Silent element started; the OS now lists the player", { status: this.#status });
          this.#primed = true;
          this.#refusalLogged = false;
          if (!this.#audioWanted && !this.#audio.paused) this.#audio.pause();
        },
        (error: unknown) => {
          // A pause() during play() aborts it; that is us, not a refusal.
          if (error instanceof DOMException && error.name === "AbortError") return;
          if (this.#refusalLogged) return;
          this.#refusalLogged = true;
          log.warn("Silent element refused to play; retrying on the next update", { error: String(error) });
        },
      )
      .finally(() => (this.#audioStarting = false));
  }

  /** Reports the position when it first appears, when play state or length changes, or after a jump. */
  #reportPosition({ positionSeconds, durationSeconds, playing }: { positionSeconds: number; durationSeconds: number; playing: boolean }): void {
    if (durationSeconds <= 0) return;
    const now = this.#now();
    const last = this.#reported;
    const expectedSeconds = last ? last.positionSeconds + (last.playing ? (now - last.at) / 1000 : 0) : 0;
    const unchanged =
      last && last.playing === playing && last.durationSeconds === durationSeconds && Math.abs(positionSeconds - expectedSeconds) < POSITION_DRIFT_SECONDS;
    if (unchanged) return;

    this.#reported = { positionSeconds, durationSeconds, playing, at: now };
    // The API throws for a position outside the duration, which a frame of rounding can cause at a track's end.
    const position = Math.min(Math.max(positionSeconds, 0), durationSeconds);
    try {
      this.#session.setPositionState({ duration: durationSeconds, playbackRate: 1, position });
    } catch {
      this.#reported = null;
    }
  }

  /** Some browsers throw for actions they don't support; the others still work, so ignore those. */
  #setHandler(action: MediaSessionAction, handler: MediaSessionActionHandler | null): void {
    try {
      this.#session.setActionHandler(action, handler);
    } catch {
      // Unsupported action.
    }
  }
}

/** What `NowPlayingBridge.update()` needs, read from the now playing store, whichever player is showing. */
export const nowPlayingState = ({ track, playback }: Pick<NowPlayingStore, "track" | "playback">): NowPlayingState => ({
  // Playing with no track can't be shown, so it counts as ready. Otherwise the status passes through, which keeps
  // `ready` (something to play) apart from `noDisc` and `loadingMetadata` (nothing yet).
  status: track || !isPlaybackActive(playback.status) ? playback.status : "ready",
  title: track?.title ?? "",
  artist: track?.artist ?? "",
  album: track?.album ?? "",
  coverUrl: track?.coverUrl ?? null,
  positionSeconds: playback.positionSeconds,
  durationSeconds: playback.durationSeconds,
  canNext: playback.canNext,
});

/** The media keys, wired to a player: either one, since they share these methods. */
export const nowPlayingControls = (
  player: Pick<CDPlayer, "resume" | "playPause" | "pause" | "previous" | "next" | "seek" | "stop">,
): NowPlayingControls => ({
  play: () => void player.resume(),
  // Only called from `ready`, where playPause() starts from the top.
  start: () => void player.playPause(),
  pause: () => void player.pause(),
  previous: () => void player.previous(),
  next: () => void player.next(),
  seek: (seconds) => void player.seek(seconds),
  stop: () => player.stop(),
});
