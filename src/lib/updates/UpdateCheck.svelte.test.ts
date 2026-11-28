import { describe, expect, it, vi } from "vitest";
import type { UpdateCheckResult } from "./checkForUpdate";
import { UpdateCheck } from "./UpdateCheck.svelte";

const UP_TO_DATE: UpdateCheckResult = { status: "up-to-date", latestVersion: "0.1.0" };

describe("UpdateCheck", () => {
  it("stores the result and clears the busy flag", async () => {
    const updateCheck = new UpdateCheck({ currentVersion: "0.1.0", check: async () => UP_TO_DATE, minimumCheckMs: 0 });
    const running = updateCheck.run();
    expect(updateCheck.isChecking).toBe(true);
    await running;
    expect(updateCheck.isChecking).toBe(false);
    expect(updateCheck.result).toEqual(UP_TO_DATE);
  });

  it("stays checking for the minimum time even when the answer is instant", async () => {
    vi.useFakeTimers();
    const updateCheck = new UpdateCheck({ currentVersion: "0.1.0", check: async () => UP_TO_DATE, minimumCheckMs: 1000 });
    const running = updateCheck.run();

    await vi.advanceTimersByTimeAsync(999);
    expect(updateCheck.isChecking).toBe(true);
    expect(updateCheck.result).toBeNull();

    await vi.advanceTimersByTimeAsync(1);
    await running;
    expect(updateCheck.isChecking).toBe(false);
    expect(updateCheck.result).toEqual(UP_TO_DATE);
    vi.useRealTimers();
  });

  it("ignores a second run while one is going", async () => {
    let calls = 0;
    const updateCheck = new UpdateCheck({
      currentVersion: "0.1.0",
      minimumCheckMs: 0,
      check: async () => {
        calls += 1;
        return UP_TO_DATE;
      },
    });
    await Promise.all([updateCheck.run(), updateCheck.run()]);
    expect(calls).toBe(1);
  });
});
