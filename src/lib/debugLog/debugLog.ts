/**
 * The webview side of the debug log (`devdocs/debug-log.md`). Everything printed to the console is also sent to
 * Rust's log file, so the existing `console.*` calls need no change. The writer is passed in, so this runs in
 * tests without Tauri.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

/** Sends one line to the log file. The real one is `tauriLogWriter`. */
export type LogWriter = (level: LogLevel, text: string) => void;

type ConsoleMethod = "debug" | "log" | "info" | "warn" | "error";

/** `console.log` has no level of its own; it is treated as info. */
const LEVEL_BY_CONSOLE_METHOD: Record<ConsoleMethod, LogLevel> = {
  debug: "debug",
  log: "info",
  info: "info",
  warn: "warn",
  error: "error",
};

// ---- Formatting ----

/** One value as text for the log. An `Error` keeps its stack, which `JSON.stringify` would drop. */
export const formatLogValue = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    // Circular structures and the like.
    return String(value);
  }
};

/** A console call's arguments as one line, joined like the console joins them. */
export const formatLogArguments = (values: unknown[]): string => values.map(formatLogValue).join(" ");

// ---- Console forwarding ----

/**
 * Wraps the console's methods so each call still prints, and is also sent to `write`. Returns a function that
 * puts the originals back (for tests).
 */
export function forwardConsoleToLog({ write, target = console }: { write: LogWriter; target?: Console }): () => void {
  const methods = Object.keys(LEVEL_BY_CONSOLE_METHOD) as ConsoleMethod[];
  const originals = methods.map((method) => [method, target[method]] as const);

  originals.forEach(([method, original]) => {
    target[method] = (...values: unknown[]) => {
      original.apply(target, values);
      write(LEVEL_BY_CONSOLE_METHOD[method], formatLogArguments(values));
    };
  });

  return () => originals.forEach(([method, original]) => (target[method] = original));
}

// ---- Global error handlers ----

/**
 * Logs errors nothing else caught: thrown in an event handler or timer (`error`), or a promise rejected with no
 * `.catch()` (`unhandledrejection`). Returns a function that removes the listeners (for tests).
 */
export function installGlobalErrorHandlers({ write, target = window }: { write: LogWriter; target?: Window }): () => void {
  const onError = ({ message, filename, lineno, colno, error }: ErrorEvent) =>
    write(
      "error",
      `Uncaught error: ${JSON.stringify({ message, source: `${filename}:${lineno}:${colno}` })}\n${formatLogValue(error)}`,
    );
  const onRejection = ({ reason }: PromiseRejectionEvent) =>
    write("error", `Unhandled rejection: ${formatLogValue(reason)}`);

  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  return () => {
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onRejection);
  };
}

// ---- Scoped loggers ----

export interface ScopedLogger {
  debug(message: string, details?: Record<string, unknown>): void;
  info(message: string, details?: Record<string, unknown>): void;
  warn(message: string, details?: Record<string, unknown>): void;
  error(message: string, details?: Record<string, unknown>): void;
}

/**
 * A logger whose lines start with `[scope]` and carry their details as one JSON string, so they can be copied
 * out of the console and searched in the file. They reach the file through the console forwarding.
 */
export function createLogger(scope: string, target: Console = console): ScopedLogger {
  const line = (message: string, details: Record<string, unknown>) =>
    `[${scope}] ${JSON.stringify({ message, ...details })}`;
  return {
    debug: (message, details = {}) => target.debug(line(message, details)),
    info: (message, details = {}) => target.info(line(message, details)),
    warn: (message, details = {}) => target.warn(line(message, details)),
    error: (message, details = {}) => target.error(line(message, details)),
  };
}
