import { describe, expect, it, vi } from "vitest";
import { trackSnapOverlay, type SnapOverlayBridge, type SnapOverlayEvent } from "./snapOverlay";

const fakeElement = (rect: { left: number; top: number; width: number; height: number }) =>
  ({ getBoundingClientRect: () => rect }) as unknown as Element;

const fakeBridge = () => {
  const listeners = new Map<SnapOverlayEvent, () => void>();
  const unlisten = vi.fn();
  const bridge = {
    setBounds: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    listen: vi.fn(async (event: SnapOverlayEvent, handler: () => void) => {
      listeners.set(event, handler);
      return unlisten;
    }),
  } satisfies SnapOverlayBridge;
  return { bridge, unlisten, fire: (event: SnapOverlayEvent) => listeners.get(event)?.() };
};

describe("trackSnapOverlay", () => {
  it("places the overlay over the element straight away", () => {
    const { bridge } = fakeBridge();

    trackSnapOverlay(fakeElement({ left: 700, top: 0, width: 46, height: 32 }), {
      bridge,
      handlers: {},
      watchLayout: () => () => {},
    });

    expect(bridge.setBounds).toHaveBeenCalledWith({ x: 700, y: 0, width: 46, height: 32 });
  });

  it("moves the overlay when the element moves, but not when it stays put", () => {
    const { bridge } = fakeBridge();
    const rect = { left: 700, top: 0, width: 46, height: 32 };
    let changed = () => {};

    trackSnapOverlay(fakeElement(rect), {
      bridge,
      handlers: {},
      watchLayout: (_, onChange) => {
        changed = onChange;
        return () => {};
      },
    });
    changed();
    rect.left = 900;
    changed();

    expect(bridge.setBounds).toHaveBeenCalledTimes(2);
    expect(bridge.setBounds).toHaveBeenLastCalledWith({ x: 900, y: 0, width: 46, height: 32 });
  });

  it("passes the overlay's events to the handlers", async () => {
    const { bridge, fire } = fakeBridge();
    const click = vi.fn();
    const enter = vi.fn();

    trackSnapOverlay(fakeElement({ left: 0, top: 0, width: 46, height: 32 }), {
      bridge,
      handlers: { click, enter },
      watchLayout: () => () => {},
    });
    await Promise.resolve();
    fire("enter");
    fire("click");
    fire("leave");

    expect(enter).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
  });

  it("removes the overlay, stops listening and ignores late events when stopped", async () => {
    const { bridge, unlisten, fire } = fakeBridge();
    const stopWatching = vi.fn();
    const click = vi.fn();

    const stop = trackSnapOverlay(fakeElement({ left: 0, top: 0, width: 46, height: 32 }), {
      bridge,
      handlers: { click },
      watchLayout: () => stopWatching,
    });
    stop();
    fire("click");
    await Promise.resolve();
    await Promise.resolve();

    expect(bridge.remove).toHaveBeenCalledOnce();
    expect(stopWatching).toHaveBeenCalledOnce();
    expect(unlisten).toHaveBeenCalledTimes(4);
    expect(click).not.toHaveBeenCalled();
  });
});
