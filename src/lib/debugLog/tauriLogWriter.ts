import { debug, error, info, warn } from "@tauri-apps/plugin-log";
import type { LogLevel, LogWriter } from "./debugLog";

const SEND_BY_LEVEL: Record<LogLevel, (message: string) => Promise<void>> = { debug, info, warn, error };

/**
 * Sends a line to the Rust log file (`tauri-plugin-log`). A failed send is dropped: logging it would go through
 * the console, which is forwarded here, and loop.
 */
export const tauriLogWriter: LogWriter = (level, text) => void SEND_BY_LEVEL[level](text).catch(() => {});
