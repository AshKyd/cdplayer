import { describe, expect, it } from "vitest";
import { CHUNK_READ_TIMEOUT_MS, RUST_DRIVE_TIMINGS, SPEED_CALL_TIMEOUT_MS, TOC_CHECK_TIMEOUT_MS } from "./driveTimings";

describe("driveTimings", () => {
  const { scsiCommandMs, cdReadBudgetMs, cdReaderWatchdogMs } = RUST_DRIVE_TIMINGS;

  it("waits longer than both SCSI commands of a speed call", () => {
    expect(SPEED_CALL_TIMEOUT_MS).toBeGreaterThan(2 * scsiCommandMs);
  });

  it("waits longer than the Rust reader watchdog for chunk reads and TOC checks", () => {
    expect(CHUNK_READ_TIMEOUT_MS).toBeGreaterThan(cdReaderWatchdogMs);
    expect(TOC_CHECK_TIMEOUT_MS).toBeGreaterThan(cdReaderWatchdogMs);
  });

  it("has a watchdog that outlasts a read using its whole budget", () => {
    expect(cdReaderWatchdogMs).toBeGreaterThan(cdReadBudgetMs);
  });
});
