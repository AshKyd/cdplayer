import { createLogger } from "$lib/debugLog/debugLog";

const log = createLogger("snap-overlay");

/** What the native overlay reports: the pointer came onto or left the button, the button was pressed or clicked. */
export type SnapOverlayEvent = "enter" | "leave" | "press" | "click";

/** Where the maximise button is, in CSS pixels from the top left of the window. */
export interface SnapBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The native side (`set_snap_overlay`, `remove_snap_overlay` and the `snap-overlay://…` events). */
export interface SnapOverlayBridge {
  setBounds(bounds: SnapBounds): Promise<void>;
  remove(): Promise<void>;
  listen(event: SnapOverlayEvent, handler: () => void): Promise<() => void>;
}

export interface SnapOverlayOptions {
  bridge: SnapOverlayBridge;
  /** Called for each event the overlay reports. The overlay swallows the pointer, so the button's own `:hover` and `click` never fire. */
  handlers: Partial<Record<SnapOverlayEvent, () => void>>;
  /** Calls `onChange` whenever the element may have moved or changed size; returns a function that stops. */
  watchLayout?: (element: Element, onChange: () => void) => () => void;
}

/** Watches the element's size and the window's size (the buttons sit on the right, so they move with it). */
const watchElementLayout = (element: Element, onChange: () => void): (() => void) => {
  const observer = new ResizeObserver(onChange);
  observer.observe(element);
  window.addEventListener("resize", onChange);
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", onChange);
  };
};

const EVENTS: SnapOverlayEvent[] = ["enter", "leave", "press", "click"];

/**
 * Keeps the native Snap Layouts overlay over `element` (the maximise button) and passes its events on. Returns a
 * function that takes the overlay away. Windows only: the overlay is what makes Windows 11 show its Snap Layouts
 * flyout over our own button; see `devdocs/window-controls.md`.
 */
export function trackSnapOverlay(element: Element, { bridge, handlers, watchLayout = watchElementLayout }: SnapOverlayOptions): () => void {
  let last: SnapBounds | null = null;
  let stopped = false;

  const sync = () => {
    const rect = element.getBoundingClientRect();
    const bounds = { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
    if (last && last.x === bounds.x && last.y === bounds.y && last.width === bounds.width && last.height === bounds.height) return;
    // Not logged: it follows every step of a window resize.
    last = bounds;
    bridge.setBounds(bounds).catch((error) => log.error("could not place overlay", { bounds, error: String(error) }));
  };

  const unlisteners = EVENTS.map((event) =>
    bridge
      .listen(event, () => {
        if (!stopped) handlers[event]?.();
      })
      .catch((error) => {
        log.error("could not listen", { event, error: String(error) });
        return () => {};
      }),
  );
  const stopWatching = watchLayout(element, sync);
  sync();
  log.debug("tracking maximise button", { bounds: last });

  return () => {
    stopped = true;
    stopWatching();
    for (const unlisten of unlisteners) void unlisten.then((stop) => stop());
    bridge.remove().catch((error) => log.error("could not remove overlay", { error: String(error) }));
    log.debug("stopped tracking maximise button", {});
  };
}
