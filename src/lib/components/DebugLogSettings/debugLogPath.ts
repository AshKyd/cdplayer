import { appLogDir, join } from "@tauri-apps/api/path";

/** This launch's log, named by `LOG_FILE_STEM` in `src-tauri/src/debug_log.rs`. */
export const DEBUG_LOG_FILE_NAME = "cdplayer.log";

/** The OS's file browser, as users know it, from the webview's user agent. */
export const fileManagerName = (userAgent: string): string => {
  if (/Mac OS X|Macintosh/.test(userAgent)) return "Finder";
  if (/Windows/.test(userAgent)) return "File Explorer";
  return "your file manager";
};

/** Where this launch's log is, in Tauri's app log dir (see `devdocs/debug-log.md`). */
export const debugLogPath = async (): Promise<string> => join(await appLogDir(), DEBUG_LOG_FILE_NAME);
