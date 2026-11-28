import { defaultKeyValueCache, type KeyValueCache } from "$lib/cache/keyValueCache";
import type { FileTag } from "./fileMetadata";

/** What is remembered about one file on an MP3 disc, by its index in the disc's playlist. */
export interface CachedFileMetadata {
  tags: FileTag[];
  /** 0 until the file has been opened for playing. */
  durationSeconds: number;
}

/**
 * Keeps the tags and lengths of the last MP3 disc's files, so the same disc doesn't have its tags read off
 * the drive again next time. Like the resume point, it belongs to one disc only: saving another disc replaces it.
 * Tests pass `memoryDiscMetadataStore()`.
 */
export interface DiscMetadataStore {
  /** The disc's files, in playlist order, or `null` when nothing is stored for `discKey`. */
  load(discKey: string): Promise<CachedFileMetadata[] | null>;
  save(discKey: string, files: CachedFileMetadata[]): Promise<void>;
}

interface StoredDiscMetadata {
  discKey: string;
  files: CachedFileMetadata[];
}

/** One fixed key, so only the most recent disc is kept. */
const CACHE_KEY = "files-disc-metadata";

const isCachedFile = (value: unknown): value is CachedFileMetadata => {
  if (typeof value !== "object" || value === null) return false;
  const { tags, durationSeconds } = value as Record<string, unknown>;
  return Array.isArray(tags) && typeof durationSeconds === "number" && Number.isFinite(durationSeconds);
};

const isStoredDiscMetadata = (value: unknown): value is StoredDiscMetadata => {
  if (typeof value !== "object" || value === null) return false;
  const { discKey, files } = value as Record<string, unknown>;
  return typeof discKey === "string" && Array.isArray(files) && files.every(isCachedFile);
};

/**
 * A store in the app's key/value cache (IndexedDB). IndexedDB rather than `localStorage` because the tags are
 * kept unfiltered and a large disc's can be big. Missing, corrupt or unreadable data reads as nothing stored;
 * a failed write is ignored, since the tags can always be read from the disc again.
 */
export const keyValueDiscMetadataStore = (cache: KeyValueCache | null = defaultKeyValueCache()): DiscMetadataStore => ({
  load: async (discKey) => {
    if (!cache) return null;
    const stored = await cache.get<unknown>(CACHE_KEY).catch(() => undefined);
    return isStoredDiscMetadata(stored) && stored.discKey === discKey ? stored.files : null;
  },
  save: async (discKey, files) => {
    if (!cache) return;
    // Plain objects only: the tracks are Svelte state proxies, which IndexedDB can't clone.
    const stored: StoredDiscMetadata = JSON.parse(JSON.stringify({ discKey, files }));
    await cache.set(CACHE_KEY, stored).catch(() => {});
  },
});

/** A store that only lives as long as the page, for tests. */
export const memoryDiscMetadataStore = (): DiscMetadataStore & { saved: StoredDiscMetadata | null } => {
  const store = {
    saved: null as StoredDiscMetadata | null,
    load: async (discKey: string) => (store.saved?.discKey === discKey ? structuredClone(store.saved.files) : null),
    save: async (discKey: string, files: CachedFileMetadata[]) => {
      store.saved = JSON.parse(JSON.stringify({ discKey, files }));
    },
  };
  return store;
};
