import { describe, expect, it } from "vitest";
import { clampVolume, volumeAfterWheel, volumeWaveCount } from "./volumeSteps";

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

describe("volumeWaveCount", () => {
  it("shows no waves when muted, then one per third", () => {
    expect([0, 0.01, 0.33, 0.34, 0.66, 0.67, 1].map(volumeWaveCount)).toEqual([0, 1, 1, 2, 2, 3, 3]);
  });

  it("stays within 0 to 3 for out-of-range values", () => {
    expect([-0.5, 1.5].map(volumeWaveCount)).toEqual([0, 3]);
  });
});
