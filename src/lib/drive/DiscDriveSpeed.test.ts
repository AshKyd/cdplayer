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
