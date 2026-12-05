import { withTimeout } from "$lib/async/withTimeout";
import { createLogger } from "$lib/debugLog/debugLog";
import { listAudioFiles } from "./listAudioFiles";
import type { OpticalVolume } from "./types";
import { VolumeWatcher } from "./VolumeWatcher.svelte";

interface Options {
  /** Lists the mounted discs; passed through to `VolumeWatcher`. */
  loadVolumes?: () => Promise<OpticalVolume[]>;
  /** Time between checks; passed through to `VolumeWatcher`. */
  intervalMs?: number;
  /** Finds the files to play on a disc. Tests pass a fake. */
  listFiles?: (mountPath: string) => Promise<string[]>;
  /** True when a newly mounted disc may start playing: no audio CD in the drive, and nothing else playing. */
  canLoad?: () => boolean;
  /** Called with the files of a newly mounted disc, in play order. */
  onFiles: (paths: string[], volume: OpticalVolume) => void;
  /** Called when the disc whose files were loaded is ejected. */
  onRemoved: (volume: OpticalVolume) => void;
  /**
   * Called once per insertion when a disc is first seen mounted, before its files are listed and whether or not
   * it may load yet, so the page can slow its drive down straight away.
   */
  onSeen?: (volume: OpticalVolume) => void;
  /** Called when a disc was listed and has no files to play, so the page can give its drive back. */
  onNoFiles?: (volume: OpticalVolume) => void;
  /** Longest finding a disc's files may take. */
  listFilesTimeoutMs?: number;
}

const log = createLogger("volume-files");

/**
 * Plays data and MP3 CDs: when one is mounted (and `canLoad` allows), its files go to `onFiles`; when it is
 * ejected, `onRemoved` is called so the player can drop them. An audio CD never reaches here: the drive's
 * TOC handles those.
 */
export class VolumeFilesLoader {
  /** The disc whose files were handed to `onFiles` and which is still mounted. */
  loaded = $state<OpticalVolume | null>(null);

  #watcher: VolumeWatcher;
  #listFiles: (mountPath: string) => Promise<string[]>;
  #canLoad: () => boolean;
  #onFiles: (paths: string[], volume: OpticalVolume) => void;
  #onRemoved: (volume: OpticalVolume) => void;
  #onSeen: (volume: OpticalVolume) => void;
  #onNoFiles: (volume: OpticalVolume) => void;
  /** Discs already tried, so each is loaded once per insertion, however many checks see it. */
  #handledMountPaths = new Set<string>();
  /** Discs already passed to `onSeen`. Separate from the handled ones: a disc is seen before it may load. */
  #seenMountPaths = new Set<string>();

  #listFilesTimeoutMs: number;

  constructor({
    loadVolumes,
    intervalMs,
    listFiles = listAudioFiles,
    canLoad = () => true,
    onFiles,
    onRemoved,
    onSeen = () => {},
    onNoFiles = () => {},
    listFilesTimeoutMs = 20_000,
  }: Options) {
    this.#onSeen = onSeen;
    this.#onNoFiles = onNoFiles;
    this.#listFilesTimeoutMs = listFilesTimeoutMs;
    this.#listFiles = listFiles;
    this.#canLoad = canLoad;
    this.#onFiles = onFiles;
    this.#onRemoved = onRemoved;
    this.#watcher = new VolumeWatcher({ loadVolumes, intervalMs, onChange: (volumes) => this.#handleChange(volumes) });
  }

  start(): void {
    this.#watcher.start();
  }

  stop(): void {
    this.#watcher.stop();
  }

  checkNow(): Promise<void> {
    return this.#watcher.checkNow();
  }

  async #handleChange(volumes: OpticalVolume[]): Promise<void> {
    const mountPaths = new Set(volumes.map(({ mount_path }) => mount_path));
    this.#handledMountPaths = new Set([...this.#handledMountPaths].filter((path) => mountPaths.has(path)));
    this.#seenMountPaths = new Set([...this.#seenMountPaths].filter((path) => mountPaths.has(path)));

    // ---- Newly mounted discs ----
    volumes
      .filter(({ mount_path }) => !this.#seenMountPaths.has(mount_path))
      .forEach((volume) => {
        this.#seenMountPaths.add(volume.mount_path);
        log.debug("Disc seen", { mountPath: volume.mount_path, device: volume.device });
        this.#onSeen(volume);
      });

    if (this.loaded && !mountPaths.has(this.loaded.mount_path)) {
      const removed = this.loaded;
      this.loaded = null;
      this.#onRemoved(removed);
    }

    const fresh = volumes.find(({ mount_path }) => !this.#handledMountPaths.has(mount_path));
    if (!fresh || !this.#canLoad()) return;
    this.#handledMountPaths.add(fresh.mount_path);

    // A disc whose folders can't be listed in time is left alone, as one with no audio files is.
    const paths = await withTimeout(this.#listFiles(fresh.mount_path), {
      milliseconds: this.#listFilesTimeoutMs,
      message: "listing the disc's files took too long",
    }).catch((reason: unknown) => {
      log.warn("Disc files not listed", { mountPath: fresh.mount_path, error: String(reason) });
      return [];
    });
    if (paths.length === 0) {
      log.debug("Disc has no files to play", { mountPath: fresh.mount_path });
      return this.#onNoFiles(fresh);
    }
    this.loaded = fresh;
    this.#onFiles(paths, fresh);
  }
}
