import { describe, expect, it } from "vitest";
import { int16InterleavedToChannels, measureOpening } from "./pcm";

describe("measureOpening", () => {
  it("finds the loudest sample and the largest step across channels", () => {
    const left = new Float32Array([0, 0.1, -0.2, 0.1]);
    const right = new Float32Array([0, 0.6, 0.5, 0.5]);

    expect(measureOpening({ channels: [left, right], sampleRate: 4, seconds: 1 })).toEqual({ peak: 0.6, largestJump: 0.6 });
  });

  it("only looks at the first `seconds`", () => {
    // A click after the first 200 ms isn't counted.
    const samples = new Float32Array(100);
    samples[50] = 1;

    expect(measureOpening({ channels: [samples], sampleRate: 100 })).toEqual({ peak: 0, largestJump: 0 });
  });

  it("is zero for no audio", () => {
    expect(measureOpening({ channels: [], sampleRate: 44100 })).toEqual({ peak: 0, largestJump: 0 });
  });
});

describe("int16InterleavedToChannels", () => {
  it("de-interleaves and scales by 32768", () => {
    const pcm = new Int16Array([-32768, 16384, 0, -16384]).buffer;
    const [left, right] = int16InterleavedToChannels(pcm);
    expect([...left]).toEqual([-1, 0]);
    expect([...right]).toEqual([0.5, -0.5]);
  });

  it("drops a trailing partial frame", () => {
    const [left, right] = int16InterleavedToChannels(new Int16Array([1, 2, 3]).buffer);
    expect(left.length).toBe(1);
    expect(right.length).toBe(1);
  });

  it("returns empty channels for empty input", () => {
    const [left] = int16InterleavedToChannels(new ArrayBuffer(0));
    expect(left.length).toBe(0);
  });
});
