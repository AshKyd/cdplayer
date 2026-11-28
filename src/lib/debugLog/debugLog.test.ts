import { describe, expect, it, vi } from "vitest";
import {
  createLogger,
  formatLogArguments,
  forwardConsoleToLog,
  installGlobalErrorHandlers,
  type LogLevel,
} from "./debugLog";

/** A writer that records what it was sent. */
const recordingWriter = () => {
  const lines: [LogLevel, string][] = [];
  return { lines, write: (level: LogLevel, text: string) => void lines.push([level, text]) };
};

/** A stand-in console with just the forwarded methods. */
const fakeConsole = () =>
  ({ debug: vi.fn(), log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) as unknown as Console;

describe("formatLogArguments", () => {
  it("joins strings, JSON and errors with their stacks", () => {
    const error = new Error("boom");
    const text = formatLogArguments(["read", { sector: 3 }, error]);
    expect(text).toContain('read {"sector":3} Error: boom');
    expect(text).toContain("debugLog.test.ts");
  });

  it("falls back to String for values JSON can't hold", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(formatLogArguments([circular, undefined])).toBe("[object Object] undefined");
  });
});

describe("forwardConsoleToLog", () => {
  it("still prints, and sends each call at its level", () => {
    const target = fakeConsole();
    const printDebug = target.debug;
    const { lines, write } = recordingWriter();
    const restore = forwardConsoleToLog({ write, target });

    target.debug("a", 1);
    target.log("b");
    target.error("c");

    expect(printDebug).toHaveBeenCalledWith("a", 1);
    expect(lines).toEqual([
      ["debug", "a 1"],
      ["info", "b"],
      ["error", "c"],
    ]);

    restore();
    expect(target.debug).toBe(printDebug);
  });
});

describe("installGlobalErrorHandlers", () => {
  it("logs uncaught errors and unhandled rejections", () => {
    const target = new EventTarget() as Window;
    const { lines, write } = recordingWriter();
    const remove = installGlobalErrorHandlers({ write, target });

    target.dispatchEvent(
      Object.assign(new Event("error"), {
        message: "bad",
        filename: "app.js",
        lineno: 4,
        colno: 2,
        error: new Error("bad"),
      }),
    );
    target.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: "nope" }));

    expect(lines[0][0]).toBe("error");
    expect(lines[0][1]).toContain('"source":"app.js:4:2"');
    expect(lines[0][1]).toContain("Error: bad");
    expect(lines[1]).toEqual(["error", "Unhandled rejection: nope"]);

    remove();
    target.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: "after" }));
    expect(lines).toHaveLength(2);
  });
});

describe("createLogger", () => {
  it("prefixes the scope and puts the details in one JSON string", () => {
    const target = fakeConsole();
    createLogger("drive-speed", target).warn("Turned off", { device: "/dev/disk4" });
    expect(target.warn).toHaveBeenCalledWith('[drive-speed] {"message":"Turned off","device":"/dev/disk4"}');
  });
});
