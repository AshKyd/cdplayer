import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpticalVolume } from "./types";
import { VolumeWatcher } from "./VolumeWatcher.svelte";

const disc: OpticalVolume = { mount_path: "/Volumes/MP3S", label: "MP3S", device: "/dev/disk4" };

describe("VolumeWatcher", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("keeps the last list when a listing never answers, and checks again next time", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let isStuck = false;
    const onChange = vi.fn();
    const watcher = new VolumeWatcher({
      loadVolumes: async () => (isStuck ? new Promise<OpticalVolume[]>(() => {}) : [disc]),
      onChange,
      listTimeoutMs: 1000,
    });
    await watcher.checkNow();

    isStuck = true;
    const checking = watcher.checkNow();
    await vi.advanceTimersByTimeAsync(1000);
    await checking;
    // Not treated as an eject.
    expect(watcher.volumes).toEqual([disc]);
    expect(onChange).toHaveBeenCalledTimes(1);

    // The stuck listing doesn't block the next check.
    isStuck = false;
    await watcher.checkNow();
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("still treats a failed listing as no discs", async () => {
    let fails = false;
    const watcher = new VolumeWatcher({
      loadVolumes: async () => {
        if (fails) throw new Error("mount failed");
        return [disc];
      },
    });
    await watcher.checkNow();
    fails = true;
    await watcher.checkNow();
    expect(watcher.volumes).toEqual([]);
  });
});
