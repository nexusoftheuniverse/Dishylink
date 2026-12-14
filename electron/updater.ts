// Update checks against the GitHub Releases feed electron-builder publishes to
// (see electron-builder.yml's `publish` block).
//
// On Windows the update is downloaded and installed: electron-updater runs the new
// NSIS installer silently, and it checks the installer's signature only when the
// running build names a signing publisher (app-update.yml's publisherName), which
// an unsigned build does not. The download is fetched by the app itself, so it
// carries no "downloaded from the internet" mark and SmartScreen never sees it.
// macOS stays detection-only: Squirrel.Mac refuses an update that is not signed
// with a real Developer ID, which this ad-hoc-signed build is not.

import { autoUpdater } from "electron-updater";

export interface UpdateState {
  available: boolean;
  version: string | null;
  /** Downloaded and ready to install on restart (Windows only). */
  ready: boolean;
}

let state: UpdateState = { available: false, version: null, ready: false };
const INSTALLS_ITSELF = process.platform === "win32";
const listeners = new Set<(state: UpdateState) => void>();

function setState(next: UpdateState): void {
  state = next;
  for (const listener of listeners) listener(state);
}

export function updateState(): UpdateState {
  return state;
}

/** Reports every later change; returns an unsubscribe. */
export function onUpdateStateChanged(listener: (state: UpdateState) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Long enough not to hammer the GitHub API from a tray app that stays open for
// days; short enough that a published release reaches an open app the same day.
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** Packaged builds only — checkForUpdates needs app-update.yml, which electron-builder
 *  writes into the packaged resources and which a dev run never has. */
export function startUpdateChecks(): void {
  autoUpdater.autoDownload = INSTALLS_ITSELF;
  // Quitting from the tray installs a downloaded update on the way out.
  autoUpdater.autoInstallOnAppQuit = INSTALLS_ITSELF;

  autoUpdater.on("update-available", (info) => {
    if (INSTALLS_ITSELF) console.log(`[main] update ${info.version} found, downloading`);
    setState({ available: true, version: info.version, ready: false });
  });
  autoUpdater.on("update-downloaded", (info) => {
    console.log(`[main] update ${info.version} downloaded, ready to install`);
    setState({ available: true, version: info.version, ready: true });
  });
  autoUpdater.on("update-not-available", () =>
    setState({ available: false, version: null, ready: false }),
  );
  // A failed check (offline, rate-limited, no releases published yet) leaves the
  // last known state as-is rather than surfacing an error to the user — but it is
  // logged, since an update that never arrives is otherwise invisible.
  autoUpdater.on("error", (error) => console.warn("[main] update check failed:", error));

  const check = (): void => void autoUpdater.checkForUpdates().catch(() => {});
  check();
  setInterval(check, CHECK_INTERVAL_MS);
}

/** Restart into the downloaded update, silently. Does nothing until one is ready. */
export function installUpdate(): void {
  if (!state.ready) return;
  console.log(`[main] installing update ${state.version}`);
  // Silent installer, and start the app again once it has run.
  autoUpdater.quitAndInstall(true, true);
}
