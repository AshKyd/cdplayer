import type { FilePlayerStatus } from "$lib/playback/FilePlayer.svelte";
import type { PlayerStatus } from "$lib/playback/playerMachine";
import { isInside, normalisePath } from "$lib/volumes/paths";

interface CanEjectOptions {
  /** Which player the page is showing. */
  mode: "cd" | "files";
  /** `CDPlayer.status`. */
  cdStatus: PlayerStatus;
  /** `FilePlayer.status`. */
  fileStatus: FilePlayerStatus;
  /** Path of the file paused on, or `null` when the file player is stopped. */
  currentFilePath: string | null;
  /** Paths of every file in the playlist. */
  playlistPaths: readonly string[];
  /** Mount path of the data or MP3 disc whose files were loaded, or `null` if none. */
  loadedMountPath: string | null;
}

/**
 * Whether the eject button is offered. Only while nothing is reading the drive: paused, or stopped (as at the
 * end of an album), so the OS can eject straight away. Never while playing, loading or buffering.
 *
 * Dropped files may not be on a disc at all, so in files mode the files must be on the loaded disc: the paused
 * file when paused, or any playlist file when stopped (a stopped player has no current file).
 */
export const canEject = ({ mode, cdStatus, fileStatus, currentFilePath, playlistPaths, loadedMountPath }: CanEjectOptions): boolean => {
  if (mode === "cd") return cdStatus === "paused" || cdStatus === "ready";
  if (!loadedMountPath) return false;

  const mountPath = normalisePath(loadedMountPath);
  const isOnDisc = (path: string) => isInside(normalisePath(path), mountPath);
  if (fileStatus === "paused") return currentFilePath !== null && isOnDisc(currentFilePath);
  if (fileStatus === "idle") return playlistPaths.some(isOnDisc);
  return false;
};
