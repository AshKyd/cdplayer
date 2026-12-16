import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { createLogger } from "../debugLog/debugLog";
import type { WindowControlsApi } from "./windowControlsTypes";

export type { WindowControlsApi };

const log = createLogger("window-controls");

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
