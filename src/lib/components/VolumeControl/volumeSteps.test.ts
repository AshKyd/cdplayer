import { describe, expect, it } from "vitest";
import { clampVolume, volumeAfterWheel, volumeWaveOpacity } from "./volumeSteps";

describe("volumeAfterWheel", () => {
  it("turns the volume up on a positive deltaY (wheel up under macOS natural scrolling)", () => {
    expect(volumeAfterWheel(0.5, { deltaY: 100 })).toBe(0.55);
    expect(volumeAfterWheel(0.5, { deltaY: -100 })).toBe(0.45);
  });

  it("moves in proportion to small trackpad deltas", () => {
    expect(volumeAfterWheel(0.5, { deltaY: 20 })).toBe(0.51);
  });

  it("scales line-based deltas", () => {
    expect(volumeAfterWheel(0.5, { deltaY: 3, deltaMode: 1 })).toBe(0.55);
  });

  it("stays between 0 and 1", () => {
    expect(volumeAfterWheel(0.98, { deltaY: 500 })).toBe(1);
    expect(volumeAfterWheel(0.02, { deltaY: -500 })).toBe(0);
  });
});

describe("clampVolume", () => {
  it("rounds to whole percent", () => {
    expect(clampVolume(0.123456)).toBe(0.12);
    expect(clampVolume(-1)).toBe(0);
    expect(clampVolume(2)).toBe(1);
  });
});

describe("volumeWaveOpacity", () => {
  /** Each wave's opacity, rounded to hundredths so floating-point noise doesn't fail the comparisons. */
  const opacities = (volume: number) =>
    [0, 1, 2].map((waveIndex) => Math.round(volumeWaveOpacity(volume, waveIndex) * 100) / 100);

  it("hides every wave when muted and shows them all at full volume", () => {
    expect(opacities(0)).toEqual([0, 0, 0]);
    expect(opacities(1)).toEqual([1, 1, 1]);
  });

  it("fades each wave in across its own third of the range", () => {
    expect(opacities(1 / 6)).toEqual([0.5, 0, 0]);
    expect(opacities(0.5)).toEqual([1, 0.5, 0]);
    expect(opacities(5 / 6)).toEqual([1, 1, 0.5]);
  });

  it("stays within 0 to 1 for out-of-range values", () => {
    expect(opacities(-0.5)).toEqual([0, 0, 0]);
    expect(opacities(1.5)).toEqual([1, 1, 1]);
  });
});
