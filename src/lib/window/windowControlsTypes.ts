import type { SnapOverlayBridge } from "./snapOverlay";

/** The host window side of our own title bar buttons (Tauri in the desktop app; a fake in Storybook). */
export interface WindowControlsApi {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  /** Calls `onChange` with whether the window is maximised, now and after every change. Returns a function that stops. */
  watchMaximized(onChange: (maximized: boolean) => void): Promise<() => void>;
  snapOverlay: SnapOverlayBridge;
}
