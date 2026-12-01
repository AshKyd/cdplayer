import { describe, expect, it } from "vitest";
import { clampVolume, volumeAfterWheel, volumeIconName } from "./volumeSteps";

describe("volumeAfterWheel", () => {
  it("turns the volume up when scrolling up and down when scrolling down", () => {
    expect(volumeAfterWheel(0.5, { deltaY: -100 })).toBe(0.55);
    expect(volumeAfterWheel(0.5, { deltaY: 100 })).toBe(0.45);
  });

  it("follows the hand, not the content, under natural scrolling", () => {
    // Natural scrolling: fingers up gives a positive deltaY.
    expect(volumeAfterWheel(0.5, { deltaY: 100, webkitDirectionInvertedFromDevice: true })).toBe(0.55);
    expect(volumeAfterWheel(0.5, { deltaY: -100, webkitDirectionInvertedFromDevice: true })).toBe(0.45);
  });

  it("moves in proportion to small trackpad deltas", () => {
    expect(volumeAfterWheel(0.5, { deltaY: -20 })).toBe(0.51);
  });

  it("scales line-based deltas", () => {
    expect(volumeAfterWheel(0.5, { deltaY: -3, deltaMode: 1 })).toBe(0.55);
  });

  it("stays between 0 and 1", () => {
    expect(volumeAfterWheel(0.98, { deltaY: -500 })).toBe(1);
    expect(volumeAfterWheel(0.02, { deltaY: 500 })).toBe(0);
  });
});

describe("clampVolume", () => {
  it("rounds to whole percent", () => {
    expect(clampVolume(0.123456)).toBe(0.12);
    expect(clampVolume(-1)).toBe(0);
    expect(clampVolume(2)).toBe(1);
  });
});

describe("volumeIconName", () => {
  it("picks mute, down or up", () => {
    expect(volumeIconName(0)).toBe("volume-mute");
    expect(volumeIconName(0.3)).toBe("volume-down");
    expect(volumeIconName(0.8)).toBe("volume-up");
  });
});
