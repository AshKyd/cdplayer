import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiscEjector } from "./DiscEjector.svelte";

vi.spyOn(console, "info").mockImplementation(() => {});
vi.spyOn(console, "error").mockImplementation(() => {});

describe("DiscEjector", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("ejects, then has the drive looked at", async () => {
    const ejectCommand = vi.fn(async () => {});
    const onEjected = vi.fn();
    const onProblem = vi.fn();
    const ejector = new DiscEjector({ ejectCommand, onEjected, onProblem });

    await ejector.eject();

    expect(ejectCommand).toHaveBeenCalledOnce();
    expect(onEjected).toHaveBeenCalledOnce();
    expect(onProblem).not.toHaveBeenCalled();
    expect(ejector.ejecting).toBe(false);
  });

  it("ignores a second press while the first is still ejecting", async () => {
    let finish = () => {};
    const ejectCommand = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const ejector = new DiscEjector({ ejectCommand });

    const first = ejector.eject();
    expect(ejector.ejecting).toBe(true);
    await ejector.eject();
    expect(ejectCommand).toHaveBeenCalledOnce();

    finish();
    await first;
    expect(ejector.ejecting).toBe(false);
  });

  it("shows the drive's refusal and doesn't look at the drive", async () => {
    const onEjected = vi.fn();
    const onProblem = vi.fn();
    const ejector = new DiscEjector({
      ejectCommand: () => Promise.reject("drutil failed: disc in use"),
      onEjected,
      onProblem,
    });

    await ejector.eject();

    expect(onEjected).not.toHaveBeenCalled();
    expect(onProblem).toHaveBeenCalledExactlyOnceWith({
      variant: "error",
      title: "Couldn't eject the disc",
      message: "drutil failed: disc in use",
      key: "eject",
    });
    expect(ejector.ejecting).toBe(false);
  });

  it("gives up on a drive that never answers", async () => {
    const onProblem = vi.fn();
    const ejector = new DiscEjector({ ejectCommand: () => new Promise(() => {}), onProblem, timeoutMs: 1000 });

    const ejecting = ejector.eject();
    await vi.advanceTimersByTimeAsync(1000);
    await ejecting;

    expect(onProblem).toHaveBeenCalledOnce();
    expect(onProblem.mock.calls[0][0].message).toBe("the drive did not answer");
    expect(ejector.ejecting).toBe(false);
  });
});
