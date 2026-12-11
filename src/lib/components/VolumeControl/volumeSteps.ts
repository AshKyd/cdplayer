/** Volume change for one mouse-wheel notch (about 100 px of `deltaY`). */
export const VOLUME_PER_NOTCH = 0.05;

/** Pixels in one wheel notch, so trackpads (many small deltas) and mice (one big delta) move the same distance. */
const PIXELS_PER_NOTCH = 100;

/** Pixels per line or page, for wheels that report `deltaMode` 1 (lines) or 2 (pages). */
const PIXELS_PER_DELTA_MODE = [1, 33, 800];

/** Keeps a volume inside 0 to 1, rounded to whole percent so repeated scrolls don't drift. */
export const clampVolume = (volume: number): number => Math.round(Math.min(Math.max(volume, 0), 1) * 100) / 100;

/** The parts of a `WheelEvent` the volume needs. */
export interface VolumeWheel {
  deltaY?: number;
  deltaMode?: number;
}

/**
 * The volume after a wheel event. A positive `deltaY` turns it up: on macOS, natural scrolling is on by default (for
 * mice too), and it reports the wheel or fingers moving up as a positive `deltaY`. Browsers don't expose the user's
 * scroll direction setting (only WebKit has `webkitDirectionInvertedFromDevice`, and it is being removed), so this is
 * the macOS default for now. It will need revisiting for Windows and Linux, where wheel up is a negative `deltaY`.
 * Trackpads send many small deltas, so the change is proportional to the distance scrolled.
 */
export const volumeAfterWheel = (volume: number, { deltaY = 0, deltaMode = 0 }: VolumeWheel): number => {
  const pixels = deltaY * (PIXELS_PER_DELTA_MODE[deltaMode] ?? 1);
  return clampVolume(volume + (pixels / PIXELS_PER_NOTCH) * VOLUME_PER_NOTCH);
};

/** Sound waves in the volume icon. */
export const VOLUME_WAVE_COUNT = 3;

/**
 * Opacity of one of the volume icon's waves (0 is nearest the speaker). Each wave owns a third of the range and fades
 * in across it, so the waves follow the volume directly: at 50%, the first is solid, the second half faded, the third
 * hidden.
 */
export const volumeWaveOpacity = (volume: number, waveIndex: number): number =>
  Math.min(Math.max(volume * VOLUME_WAVE_COUNT - waveIndex, 0), 1);
