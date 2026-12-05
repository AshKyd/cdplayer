import { describe, expect, it, vi } from "vitest";
import { DiscDriveSpeed } from "./DiscDriveSpeed";
import { MAX_DRIVE_SPEED, type DriveSpeedCommands } from "./driveSpeed";

vi.spyOn(console, "debug").mockImplementation(() => {});

const disc = {
  mount_path: "/Volumes/MP3/",
  label: "MP3",
  device: "/dev/disk4",
};

/** A drive that takes every speed, recording what it was asked. */
const fakeCommands = () => {
  const requests: { device: string; kbPerSecond: number }[] = [];
  const commands: DriveSpeedCommands = {
    getSpeed: async () => ({
      media: "dvd",
      kbPerSecond: 22160,
      verified: true,
    }),
    setSpeed: async ({ device, kbPerSecond }) => {
      requests.push({ device, kbPerSecond });
      return {
        media: "dvd",
        kbPerSecond: Math.min(kbPerSecond, 22160),
        verified: true,
      };
    },
  };
  return { commands, requests };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("DiscDriveSpeed", () => {
  it("slows the drive as soon as the disc is set, before any file opens", async () => {
    const { commands, requests } = fakeCommands();
    const driveSpeed = new DiscDriveSpeed({ commands });

    driveSpeed.setDisc(disc);
    await settle();

    // 200 KB/s × 3 headroom = 600 KB/s, so DVD 1x (1350).
    expect(requests).toEqual([{ device: "/dev/disk4", kbPerSecond: 1350 }]);
  });

  it("keeps the speed it found when the same disc is set again", async () => {
    const { commands, requests } = fakeCommands();
    const driveSpeed = new DiscDriveSpeed({ commands });
    driveSpeed.setDisc(disc);
    await settle();

    driveSpeed.setDisc({ ...disc });
    await settle();

    expect(requests).toEqual([{ device: "/dev/disk4", kbPerSecond: 1350 }]);
  });

  it("raises the speed only for a file on the disc that needs more", async () => {
    const { commands, requests } = fakeCommands();
    const driveSpeed = new DiscDriveSpeed({ commands });
    driveSpeed.setDisc(disc);
    await settle();
    requests.length = 0;

    driveSpeed.applyReadRate({ path: "/Users/ash/Music/a.wav", bytesPerSecond: 3_000_000 });
    driveSpeed.applyReadRate({ path: "/Volumes/MP3/a.mp3", bytesPerSecond: 40_000 });
    await settle();
    expect(requests).toEqual([]);

    driveSpeed.applyReadRate({ path: "/Volumes/MP3/big.wav", bytesPerSecond: 600_000 });
    await settle();
    expect(requests).toEqual([{ device: "/dev/disk4", kbPerSecond: 2700 }]);
  });

  it("slows the loaded disc's drive for files on that disc only", async () => {
    const { commands, requests } = fakeCommands();
    const driveSpeed = new DiscDriveSpeed({ commands });
    const onDisc = { path: "/Volumes/MP3/a.mp3", bytesPerSecond: 40_000 };

    driveSpeed.applyReadRate(onDisc);
    driveSpeed.setDisc(disc);
    // A dropped file at a far higher rate leaves the disc's drive alone.
    driveSpeed.applyReadRate({ path: "/Users/ash/Music/a.wav", bytesPerSecond: 3_000_000 });
    driveSpeed.applyReadRate(onDisc);
    await settle();
    driveSpeed.setDisc(null);
    driveSpeed.applyReadRate(onDisc);
    await settle();

    expect(requests).toEqual([{ device: "/dev/disk4", kbPerSecond: 1350 }]);
  });

  it("gives the drive its own speed back on close", async () => {
    const { commands, requests } = fakeCommands();
    const driveSpeed = new DiscDriveSpeed({ commands });
    driveSpeed.setDisc(disc);
    driveSpeed.applyReadRate({ path: "/Volumes/MP3/a.mp3", bytesPerSecond: 40_000 });
    driveSpeed.restore();
    await settle();

    expect(requests.at(-1)).toEqual({ device: "/dev/disk4", kbPerSecond: MAX_DRIVE_SPEED });
  });

  it("knows which files are on the disc", () => {
    const driveSpeed = new DiscDriveSpeed({
      commands: fakeCommands().commands,
    });
    expect(driveSpeed.isOnDisc("/Volumes/MP3/a.mp3")).toBe(false);

    driveSpeed.setDisc(disc);
    expect(driveSpeed.isOnDisc("/Volumes/MP3/Album/a.mp3")).toBe(true);
    expect(driveSpeed.isOnDisc("/Users/ash/Music/a.mp3")).toBe(false);
    expect(driveSpeed.isOnDisc("/Volumes/MP3 Two/a.mp3")).toBe(false);
  });
});
