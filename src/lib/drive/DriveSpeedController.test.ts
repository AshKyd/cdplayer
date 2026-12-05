import { describe, expect, it, vi } from "vitest";
import { DriveSpeedController } from "./DriveSpeedController";
import { MAX_DRIVE_SPEED, type DriveSpeed, type DriveSpeedCommands, type OpticalMedia } from "./driveSpeed";

const debugLog = vi.spyOn(console, "debug").mockImplementation(() => {});
vi.spyOn(console, "warn").mockImplementation(() => {});

interface FakeDriveOptions {
  media?: OpticalMedia;
  /** Speeds the drive supports, slowest first. A request is rounded down to one of these; below the first it is ignored. */
  supportedKb?: number[];
  verified?: boolean;
  failGet?: boolean;
}

/** A drive like the ASUS BC-12D2HT with a DVD-R: 2x (2770) and 16x (22160), ignores 1x. */
const fakeDrive = ({
  media = "dvd",
  supportedKb = [2770, 22160],
  verified = true,
  failGet = false,
}: FakeDriveOptions = {}) => {
  let currentKb = supportedKb.at(-1) ?? 0;
  const requests: number[] = [];
  const commands: DriveSpeedCommands = {
    getSpeed: async () => {
      if (failGet) throw new Error("drive speed is not supported on this platform");
      return { media, kbPerSecond: currentKb, verified };
    },
    setSpeed: async ({ kbPerSecond }): Promise<DriveSpeed> => {
      requests.push(kbPerSecond);
      const roundedDown = supportedKb.filter((supported) => supported <= kbPerSecond).at(-1);
      if (roundedDown !== undefined) currentKb = roundedDown;
      return {
        media,
        kbPerSecond: verified ? currentKb : kbPerSecond,
        verified,
      };
    },
  };
  return { commands, requests, currentKb: () => currentKb };
};

/** 320 kbps MP3. */
const mp3 = { bytesPerSecond: 40_000 };

describe("DriveSpeedController", () => {
  it("climbs past an ignored speed to the slowest the drive takes, without asking for full speed first", async () => {
    const drive = fakeDrive();
    const controller = new DriveSpeedController({
      device: "/dev/disk4",
      commands: drive.commands,
    });

    await controller.readSteady(mp3);

    // 1x DVD (1350) is ignored, 2x (2700) rounds down to... nothing below 2770, so it is ignored too; 4x takes 2770.
    expect(drive.requests).toEqual([1350, 2700, 5400]);
    expect(drive.currentKb()).toBe(2770);
  });

  it("logs why each rung was kept or passed over", async () => {
    debugLog.mockClear();
    const drive = fakeDrive({ supportedKb: [1350, 22160] });
    const controller = new DriveSpeedController({ device: "/dev/disk4", commands: drive.commands });

    // Needs 1800 KB/s, so the first rung is 2x (2700), which this drive rounds down to 1350: too low.
    await controller.readSteady({ bytesPerSecond: 600_000 });

    const rungLines = debugLog.mock.calls
      .map(([line]) => String(line))
      .filter((line) => line.includes("Steady rung tried"));
    expect(rungLines[0]).toContain('"askedKb":2700');
    expect(rungLines[0]).toContain('"result":"rounded too low"');
  });

  it("does nothing for a file the current speed already covers", async () => {
    const drive = fakeDrive();
    const controller = new DriveSpeedController({
      device: "/dev/disk4",
      commands: drive.commands,
    });
    await controller.readSteady(mp3);
    drive.requests.length = 0;

    await controller.readSteady({ bytesPerSecond: 16_000 });
    await controller.readSteady(mp3);

    expect(drive.requests).toEqual([]);
  });

  it("reuses the speed it found after a restore", async () => {
    const drive = fakeDrive();
    const controller = new DriveSpeedController({
      device: "/dev/disk4",
      commands: drive.commands,
    });
    await controller.readSteady(mp3);
    await controller.restore();
    drive.requests.length = 0;

    await controller.readSteady(mp3);

    expect(drive.requests).toEqual([2770]);
  });

  it("accepts a drive that is still slowed from an earlier run", async () => {
    const drive = fakeDrive();
    const controller = new DriveSpeedController({ device: "/dev/disk4", commands: drive.commands });
    await controller.readSteady(mp3);

    // A new controller (the app restarted) finds the drive at 2770 and ignoring 1x and 2x.
    const restarted = new DriveSpeedController({ device: "/dev/disk4", commands: drive.commands });
    drive.requests.length = 0;
    await restarted.readSteady(mp3);

    expect(drive.requests).toEqual([1350, 2700]);
    expect(drive.currentKb()).toBe(2770);
  });

  it("moves up when the drive rounds below what the file needs", async () => {
    // A WAV needs 176.4 KB/s × 3 = 530; 4x CD (704) rounds down to 400, too slow, so 8x (1408) is tried.
    const drive = fakeDrive({ media: "cd", supportedKb: [400, 1400, 7056] });
    const controller = new DriveSpeedController({
      device: "/dev/disk4",
      commands: drive.commands,
    });

    await controller.readSteady({ bytesPerSecond: 176_400 });

    expect(drive.requests).toEqual([704, 1408]);
    expect(drive.currentKb()).toBe(1400);
  });

  it("stops searching when the drive takes nothing slower", async () => {
    // Only 32x DVD, above the top rung (16x, 22160), which it would report back unchanged.
    const drive = fakeDrive({ supportedKb: [44320] });
    const controller = new DriveSpeedController({
      device: "/dev/disk4",
      commands: drive.commands,
    });

    await controller.readSteady(mp3);
    await controller.restore();
    drive.requests.length = 0;
    await controller.readSteady(mp3);

    // The search isn't repeated for every file.
    expect(drive.requests).toEqual([]);
    expect(drive.currentKb()).toBe(44320);
  });

  it("trusts a drive that can't report its speed", async () => {
    const drive = fakeDrive({ verified: false });
    const controller = new DriveSpeedController({
      device: "/dev/sr0",
      commands: drive.commands,
    });

    await controller.readSteady(mp3);

    expect(drive.requests).toEqual([1350]);
  });

  it("runs calls one at a time, in order", async () => {
    const drive = fakeDrive();
    const controller = new DriveSpeedController({
      device: "/dev/disk4",
      commands: drive.commands,
    });

    void controller.readSteady(mp3);
    await controller.restore();
    await controller.restore();

    expect(drive.requests).toEqual([1350, 2700, 5400, MAX_DRIVE_SPEED]);
    expect(drive.currentKb()).toBe(22160);
  });

  it("turns itself off when the drive can't be asked", async () => {
    const drive = fakeDrive({ failGet: true });
    const controller = new DriveSpeedController({
      device: "/dev/disk4",
      commands: drive.commands,
    });

    await controller.readSteady(mp3);
    await controller.restore();

    expect(drive.requests).toEqual([]);
  });
});

describe("DriveSpeedController with a drive that stops answering", () => {
  it("turns control off after a call times out, so later requests don't wait behind it", async () => {
    vi.useFakeTimers();
    const setCalls: number[] = [];
    const commands: DriveSpeedCommands = {
      getSpeed: async () => ({ media: "cd", kbPerSecond: 7056, verified: true }),
      setSpeed: ({ kbPerSecond }) => {
        setCalls.push(kbPerSecond);
        return new Promise<DriveSpeed>(() => {});
      },
    };
    const controller = new DriveSpeedController({ device: "/dev/disk4", commands, commandTimeoutMs: 1000 });

    const steady = controller.readSteady(mp3);
    await vi.advanceTimersByTimeAsync(1000);
    await steady;

    // Dropped straight away instead of queueing behind the stuck call.
    await controller.restore();
    expect(setCalls).toEqual([176]);
    vi.useRealTimers();
  });
});
