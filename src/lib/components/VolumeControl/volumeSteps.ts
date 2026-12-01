/** Volume change for one mouse-wheel notch (about 100 px of `deltaY`). */
export const VOLUME_PER_NOTCH = 0.05;

/** Pixels in one wheel notch, so trackpads (many small deltas) and mice (one big delta) move the same distance. */
const PIXELS_PER_NOTCH = 100;

/** Pixels per line or page, for wheels that report `deltaMode` 1 (lines) or 2 (pages). */
const PIXELS_PER_DELTA_MODE = [1, 33, 800];

/** Keeps a volume inside 0 to 1, rounded to whole percent so repeated scrolls don't drift. */
export const clampVolume = (volume: number): number => Math.round(Math.min(Math.max(volume, 0), 1) * 100) / 100;

/** The parts of a `WheelEvent` the volume needs. `webkitDirectionInvertedFromDevice` is WebKit-only. */
export interface VolumeWheel {
  deltaY?: number;
  deltaMode?: number;
  /** True when the OS flips the delta (macOS natural scrolling), so `deltaY` is the opposite of the hand's movement. */
  webkitDirectionInvertedFromDevice?: boolean;
}

/**
 * The volume after a wheel event. Moving the wheel or fingers up turns it up, whatever the OS scroll
 * direction setting: macOS natural scrolling flips `deltaY`, and WebKit reports that, so it is flipped back.
 * Trackpads send many small deltas, so the change is proportional to the distance scrolled.
 */
export const volumeAfterWheel = (
  volume: number,
  { deltaY = 0, deltaMode = 0, webkitDirectionInvertedFromDevice = false }: VolumeWheel,
): number => {
  // Negative is the hand moving up.
  const handDelta = webkitDirectionInvertedFromDevice ? -deltaY : deltaY;
  const pixels = handDelta * (PIXELS_PER_DELTA_MODE[deltaMode] ?? 1);
  return clampVolume(volume - (pixels / PIXELS_PER_NOTCH) * VOLUME_PER_NOTCH);
};

/** The bootstrap icon for a volume: muted at 0, a quiet speaker below half, a loud one above. */
export const volumeIconName = (volume: number): string => {
  if (volume <= 0) return "volume-mute";
  return volume < 0.5 ? "volume-down" : "volume-up";
};
