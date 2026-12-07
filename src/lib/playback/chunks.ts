import { MAX_CHUNK_SECTORS, SECTORS_PER_SECOND, type Track } from "$lib/disc/types";
import { CD_CHUNK_SECONDS, CD_FIRST_CHUNK_SECONDS } from "./buffering";

const FIRST_CHUNK_SECTORS = CD_FIRST_CHUNK_SECONDS * SECTORS_PER_SECOND;
/** Never more than the `cd-track` protocol serves. */
const CHUNK_SECTORS = Math.min(CD_CHUNK_SECONDS * SECTORS_PER_SECOND, MAX_CHUNK_SECTORS);

export const trackSectorCount = ({ first_sector, last_sector }: Track) => last_sector - first_sector + 1;

/** Track-relative sector to start from, clamped to the track. */
export const startSectorForTime = (track: Track, timeSeconds: number) =>
  Math.min(Math.max(0, Math.floor(timeSeconds * SECTORS_PER_SECOND)), trackSectorCount(track) - 1);

/** Size of the next request: short for the first chunk, full after, never past the track end. */
export const nextChunkSectorCount = (track: Track, cursorSector: number, isFirstChunk: boolean) =>
  Math.min(isFirstChunk ? FIRST_CHUNK_SECTORS : CHUNK_SECTORS, trackSectorCount(track) - cursorSector);

/**
 * A clean read slower than this multiple of real time is worth a log line. At 4x a 5 s chunk takes about 1.25 s;
 * one that takes over half its length means the drive retried (a scratch it got through in the end), or spun up.
 */
const SLOW_READ_MULTIPLE = 2;

/**
 * Whether a chunk read went badly enough to log: some sectors were unreadable (sent as silence), or it was slow.
 * Every chunk is read, so a good one logs nothing.
 */
export const isTroubledRead = ({ readMs, sectorsRead, unreadableSectors }: { readMs: number; sectorsRead: number; unreadableSectors: number }) =>
  unreadableSectors > 0 || readMs * SLOW_READ_MULTIPLE > (sectorsRead / SECTORS_PER_SECOND) * 1000;

/** One queued track's place on the `WebAudioHandler` timeline, which runs continuously across tracks. */
export interface TrackSpan {
  trackNumber: number;
  /** Timeline second at which this track's first scheduled sample plays. */
  startSeconds: number;
  /** Seconds into the track that the first scheduled sample is (non-zero when playback started mid-track). */
  offsetSeconds: number;
}

/** Index of the span playing at `timelineSeconds`: the last span that has started (0 before the first). */
export const currentSpanIndex = (spans: TrackSpan[], timelineSeconds: number) =>
  Math.max(0, spans.findLastIndex(({ startSeconds }) => startSeconds <= timelineSeconds));

/** `baseUrl` is the protocol's root, from `cdTrackBaseUrl()`: it differs by platform. */
export const chunkUrl = (baseUrl: string, trackNumber: number, startSector: number, sectorCount: number) =>
  `${baseUrl}track/${trackNumber}?start=${startSector}&count=${sectorCount}`;
