// Sends the window's errors to the desktop app's log file (electron/appLog.ts), so
// a bug report can carry them. Without a desktop host (the browser extension, a
// plain tab) there is no file, and this does nothing beyond the console it already
// had.

/** One error as a log line: its message and stack, plus where it was caught. */
export function describeError(error: unknown, context?: string): string {
  const body =
    error instanceof Error
      ? (error.stack ?? `${error.name}: ${error.message}`)
      : typeof error === "string"
        ? error
        : (() => {
            try {
              return JSON.stringify(error);
            } catch {
              return String(error);
            }
          })();
  return context ? `${context}: ${body}` : body;
}

export function reportWindowError(error: unknown, context?: string): void {
  try {
    window.dishlink?.logWindowError?.(describeError(error, context));
  } catch {
    // Reporting an error must never raise one.
  }
}

/** Catches what nothing else did: a throw outside React, a rejected promise no
 *  one awaited. Installed once, by the desktop entry point. */
export function installWindowErrorReporting(): void {
  window.addEventListener("error", (event) => {
    reportWindowError(event.error ?? event.message, "uncaught error");
  });
  window.addEventListener("unhandledrejection", (event) => {
    reportWindowError(event.reason, "unhandled rejection");
  });
}
