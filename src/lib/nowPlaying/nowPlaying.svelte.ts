import { createLogger } from "$lib/debugLog/debugLog";
import type { PlayerStatus } from "$lib/playback/playerMachine";

/** Which player is showing: the audio CD, or files (an MP3 disc or dropped files). */
export type NowPlayingSource = "cd" | "files";

/** The track the showing player is on. */
export interface NowPlayingTrack {
  /** Tells one track from another: the file's full path, or `cd:<number>` for a disc track. */
  key: string;
  title: string;
  artist: string;
  album: string;
  /** Release year, or empty. */
  year: string;
  coverUrl: string | null;
  /** Position on the album (the CD track number, or the file's track tag). 0 when unknown. */
  trackNumber: number;
  /**
   * The title and artist come from real metadata (MusicBrainz, CD-Text or the file's tags), not stand-ins such as
   * "Track 3" or a file name. Only identified tracks are sent to Last.fm.
   */
  isIdentified: boolean;
}

/** How far the showing player is through its track. Changes every frame while playing. */
export interface NowPlayingPlayback {
  /** Both players in `CDPlayer`'s words: an idle file player is `ready`. */
  status: PlayerStatus;
  positionSeconds: number;
  durationSeconds: number;
  /** A track is queued after this one. */
  canNext: boolean;
}

/**
 * What a player gives the store. The two readers are called inside `$derived`, so they re-run whenever the player
 * state they read changes. They are split so the track (and its tag parsing) isn't worked out again on every frame.
 */
export interface NowPlayingFeed {
  source: NowPlayingSource;
  readTrack: () => NowPlayingTrack | null;
  readPlayback: () => NowPlayingPlayback;
}

const IDLE_PLAYBACK: NowPlayingPlayback = { status: "noDisc", positionSeconds: 0, durationSeconds: 0, canNext: false };

const log = createLogger("now-playing");

/**
 * The one place that says what is playing, whichever player plays it. Each player sets its feed when it becomes
 * the one showing (a disc goes in, a run starts) and clears it when its disc goes away. The OS media controls,
 * Last.fm and the page's controls bar read from here instead of reading the players.
 */
export class NowPlayingStore {
  #feed = $state.raw<NowPlayingFeed | null>(null);

  track = $derived<NowPlayingTrack | null>(this.#feed?.readTrack() ?? null);
  playback = $derived<NowPlayingPlayback>(this.#feed?.readPlayback() ?? IDLE_PLAYBACK);

  /** Makes `feed` the one showing. Setting the same source again does nothing. */
  set(feed: NowPlayingFeed): void {
    if (this.#feed === feed) return;
    log.info("Source set", { source: feed.source, previous: this.#feed?.source ?? null });
    this.#feed = feed;
  }

  /** Clears the store, but only if `source` is still the one showing: a player going away doesn't clear the other. */
  clear(source: NowPlayingSource): void {
    if (this.#feed?.source !== source) return;
    log.info("Source cleared", { source });
    this.#feed = null;
  }
}

/** The app's store, shared by both players and everything that shows what is playing. */
export const nowPlaying = new NowPlayingStore();
