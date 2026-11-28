import { isTauri } from "@tauri-apps/api/core";
import type { ClientInit, HandleClientError } from "@sveltejs/kit";
import { forwardConsoleToLog, formatLogValue, installGlobalErrorHandlers } from "$lib/debugLog/debugLog";
import { tauriLogWriter } from "$lib/debugLog/tauriLogWriter";

// ---- Debug log ----
// Runs once per window (main and settings). Outside Tauri (Storybook, the website) there is no log file.

export const init: ClientInit = () => {
  if (!isTauri()) return;
  forwardConsoleToLog({ write: tauriLogWriter });
  installGlobalErrorHandlers({ write: tauriLogWriter });
};

/** Errors SvelteKit catches itself while loading or rendering a route; they never reach the global handlers. */
export const handleError: HandleClientError = ({ error, status, message }) => {
  console.error(`[sveltekit] ${JSON.stringify({ status, message })}\n${formatLogValue(error)}`);
};
