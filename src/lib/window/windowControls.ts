import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { createLogger } from "$lib/debugLog/debugLog";
import type { SnapOverlayBridge } from "./snapOverlay";

const log = createLogger("window-controls");

/** The Tauri side of our own title bar buttons (Windows, where the main window has no native title bar). */
export interface WindowControlsApi {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  /** Calls `onChange` with whether the window is maximised, now and after every change. Returns a function that stops. */
  watchMaximized(onChange: (maximized: boolean) => void): Promise<() => void>;
  snapOverlay: SnapOverlayBridge;
}

const logged = (action: string, run: () => Promise<void>) => async () => {
  log.debug(action, {});
  await run().catch((error) => log.error(`${action} failed`, { error: String(error) }));
};

export function tauriWindowControls(): WindowControlsApi {
  const appWindow = getCurrentWebviewWindow();
  return {
    minimize: logged("minimize", () => appWindow.minimize()),
    toggleMaximize: logged("toggle maximize", () => appWindow.toggleMaximize()),
    close: logged("close", () => appWindow.close()),
    async watchMaximized(onChange) {
      let lastKnown = await appWindow.isMaximized();
      onChange(lastKnown);
      // Maximising has no event of its own, but it always resizes the window.
      return appWindow.onResized(async () => {
        const maximized = await appWindow.isMaximized();
        if (maximized === lastKnown) return;
        lastKnown = maximized;
        log.debug("maximized changed", { maximized });
        onChange(maximized);
      });
    },
    snapOverlay: {
      setBounds: (bounds) => invoke("set_snap_overlay", { bounds }),
      remove: () => invoke("remove_snap_overlay"),
      listen: (event, handler) => appWindow.listen(`snap-overlay://${event}`, handler),
    },
  };
}
