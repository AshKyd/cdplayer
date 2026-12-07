import { describe, expect, it } from "vitest";
import { OutputStallDetector } from "./outputStallDetector";

/** Feeds readings as [wall, context] pairs and returns what each one reported. */
const feed = (detector: OutputStallDetector, readings: Array<[number, number]>) =>
  readings.map(([wallSeconds, contextSeconds]) => detector.sample({ wallSeconds, contextSeconds }));

describe("OutputStallDetector", () => {
  it("reports nothing while the clocks keep pace", () => {
    const detector = new OutputStallDetector();
    const readings = Array.from({ length: 20 }, (_, index): [number, number] => [index * 0.25, 100 + index * 0.25]);

    expect(feed(detector, readings).every((report) => report === null)).toBe(true);
  });

  it("reports a stall once the context clock moves again", () => {
    const detector = new OutputStallDetector();

    const reports = feed(detector, [
      [0, 10],
      [0.25, 10.25],
      // The context clock stops for 300 ms, then moves on.
      [0.5, 10.25],
      [0.75, 10.45],
      [1, 10.7],
    ]);

    expect(reports.slice(0, 4)).toEqual([null, null, null, null]);
    expect(reports[4]).toEqual({ stallMs: 300, overSeconds: 0.75 });
  });

  it("adds up a stall spread across several readings", () => {
    const detector = new OutputStallDetector();

    const reports = feed(detector, [
      [0, 0],
      [0.25, 0.22],
      [0.5, 0.44],
      [0.75, 0.69],
    ]);

    expect(reports[3]).toEqual({ stallMs: 60, overSeconds: 0.75 });
  });

  it("ignores the clock's step size: a reading behind then one ahead", () => {
    const detector = new OutputStallDetector();

    const reports = feed(detector, [
      [0, 0],
      [0.25, 0.227],
      [0.5, 0.5],
      [0.75, 0.75],
    ]);

    expect(reports.every((report) => report === null)).toBe(true);
  });

  it("ignores a short stall", () => {
    const detector = new OutputStallDetector();

    expect(feed(detector, [[0, 0], [0.25, 0.22], [0.5, 0.47]])).toEqual([null, null, null]);
  });

  it("doesn't add slow drift between the clocks into a stall", () => {
    const detector = new OutputStallDetector();
    // The device clock runs 0.1% slow: 1 ms behind every second, an hour's worth.
    const readings = Array.from({ length: 14400 }, (_, index): [number, number] => [index * 0.25, index * 0.25 * 0.999]);

    expect(feed(detector, readings).every((report) => report === null)).toBe(true);
  });

  it("starts over after reset, so time spent paused isn't a stall", () => {
    const detector = new OutputStallDetector();
    feed(detector, [[0, 0], [0.25, 0.25]]);

    detector.reset();

    expect(feed(detector, [[10, 0.25], [10.25, 0.5]])).toEqual([null, null]);
  });
});
