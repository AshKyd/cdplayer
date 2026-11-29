import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TimeoutError, withTimeout } from "./withTimeout";

describe("withTimeout", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("settles like the promise when it is in time", async () => {
    await expect(withTimeout(Promise.resolve(5), { milliseconds: 100, message: "late" })).resolves.toBe(5);
    await expect(withTimeout(Promise.reject(new Error("no")), { milliseconds: 100, message: "late" })).rejects.toThrow("no");
  });

  it("rejects with a TimeoutError once the time is up", async () => {
    const waiting = withTimeout(new Promise(() => {}), { milliseconds: 100, message: "the drive is not responding" });
    const settled = expect(waiting).rejects.toThrow(TimeoutError);
    await vi.advanceTimersByTimeAsync(100);
    await settled;
    await expect(waiting).rejects.toThrow("the drive is not responding");
  });

  it("leaves no timer behind", async () => {
    await withTimeout(Promise.resolve(1), { milliseconds: 100, message: "late" });
    expect(vi.getTimerCount()).toBe(0);
  });
});
