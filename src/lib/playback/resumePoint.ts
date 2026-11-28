import type { Track } from "$lib/disc/types";
import { isInside, normalisePath } from "$lib/volumes/paths";

/** Where an audio CD was, by its track numbers. */
export interface CdResumePoint {
  readonly kind: "cd";
  /** `tocFingerprint()` of the disc. */
  readonly discKey: string;
  /** The queue's track numbers, the current track first. */
  readonly queueTrackNumbers: readonly number[];
  /** Seconds into the current track. */
  readonly positionSeconds: number;
}

/** Where an MP3 (data) disc was, by its place in the disc's playlist. */
export interface FilesResumePoint {
  readonly kind: "files";
  /** `filesDiscKey()` of the disc. */
  readonly discKey: string;
  /** Index in the playlist of the file that was playing. */
  readonly index: number;
  /** Seconds into that file. */
  readonly positionSeconds: number;
}

/**
 * Where playback was on the last disc played, so the same disc can carry on from there next time.
 * There is one point for both kinds of disc: it belongs to the last disc, so any other disc (audio CD or
 * MP3 disc) counts as a new one and starts from the top.
 */
export type ResumePoint = CdResumePoint | FilesResumePoint;

/** Keeps one resume point between runs. Tests pass `memoryResumeStore()`. */
export interface ResumeStore {
  load(): ResumePoint | null;
  save(point: ResumePoint): void;
  clear(): void;
}

/** Where a `localStorageResumeStore` keeps its data. `localStorage` fits. */
export interface ResumeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const STORAGE_KEY = "cdplayer.resumePoint";

const isPosition = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

const isResumePoint = (value: unknown): value is ResumePoint => {
  if (typeof value !== "object" || value === null) return false;
  const point = value as Record<string, unknown>;
  if (typeof point.discKey !== "string" || !isPosition(point.positionSeconds)) return false;
  if (point.kind === "files") return Number.isInteger(point.index) && (point.index as number) >= 0;
  if (point.kind !== "cd") return false;
  const { queueTrackNumbers } = point;
  return Array.isArray(queueTrackNumbers) && queueTrackNumbers.length > 0 && queueTrackNumbers.every(Number.isInteger);
};

const parseResumePoint = (json: string | null): ResumePoint | null => {
  if (!json) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    return isResumePoint(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const browserStorage = (): ResumeStorage | null => (typeof localStorage === "undefined" ? null : localStorage);

/** A resume store in `localStorage`. Missing, corrupt or wrongly typed data reads as no resume point. */
export const localStorageResumeStore = (storage: ResumeStorage | null = browserStorage()): ResumeStore => ({
  load: () => parseResumePoint(storage?.getItem(STORAGE_KEY) ?? null),
  save: (point) => storage?.setItem(STORAGE_KEY, JSON.stringify(point)),
  clear: () => storage?.removeItem(STORAGE_KEY),
});

/** A resume store that only lives as long as the page, for tests. */
export const memoryResumeStore = (): ResumeStore => {
  let saved: ResumePoint | null = null;
  return {
    load: () => saved,
    save: (point) => (saved = point),
    clear: () => (saved = null),
  };
};

/* ── Audio CDs ───────────────────────────────────────────────────────────────────────────────── */

/**
 * The queue to resume on this audio CD, or `null` when the point belongs to another disc or names no audio
 * track on it. Track numbers that aren't audio tracks on the disc are dropped.
 */
export const resumeQueueFor = ({
  point,
  discKey,
  tracks,
}: {
  point: ResumePoint | null;
  discKey: string;
  tracks: readonly Track[];
}): { queue: Track[]; positionSeconds: number } | null => {
  if (point?.kind !== "cd" || point.discKey !== discKey) return null;
  const queue = point.queueTrackNumbers.flatMap((number) =>
    tracks.filter((track) => track.number === number && track.is_audio),
  );
  const [current] = queue;
  if (!current || current.number !== point.queueTrackNumbers[0]) return null;
  return { queue, positionSeconds: point.positionSeconds };
};

/* ── MP3 discs ───────────────────────────────────────────────────────────────────────────────── */

/**
 * Tells MP3 discs apart by their name and the files in their playlist. Paths are taken relative to the
 * disc, because the same disc can be mounted at a different folder next time (`/Volumes/NAME 1`).
 */
export const filesDiscKey = ({ label, mountPath, paths }: { label: string; mountPath: string; paths: readonly string[] }): string => {
  const root = normalisePath(mountPath);
  const relativePaths = paths.map((path) => {
    const normalised = normalisePath(path);
    return isInside(normalised, root) ? normalised.slice(root.length).replace(/^\//, "") : normalised;
  });
  return JSON.stringify(["files", label, ...relativePaths]);
};

/** The file and position to resume on this MP3 disc, or `null` when the point belongs to another disc or is past the playlist. */
export const resumeFileFor = ({
  point,
  discKey,
  trackCount,
}: {
  point: ResumePoint | null;
  discKey: string;
  trackCount: number;
}): { index: number; positionSeconds: number } | null => {
  if (point?.kind !== "files" || point.discKey !== discKey || point.index >= trackCount) return null;
  return { index: point.index, positionSeconds: point.positionSeconds };
};
