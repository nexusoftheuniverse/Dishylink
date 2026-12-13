// The recorder's list of what LAN devices announced themselves as, shared by every
// row and panel that shows a device.
//
// One poll for the whole window, however many rows ask: a device list of forty
// rows must not mean forty requests. It runs only while something is subscribed,
// once a minute, against the recorder on this machine; the recorder itself scans
// the LAN only every fifteen minutes, so asking more often would find nothing new.
// A host with no recorder behind /api (the browser extension) answers not-ok,
// which reads as "nothing announced" and leaves every device as it was.

import { useSyncExternalStore } from "react";
import { apiRequest } from "../lib/apiHost";
import { identitiesByAddress, type DeviceIdentity } from "../lib/deviceIdentity";

const REFRESH_MS = 60_000;

let snapshot: Map<string, DeviceIdentity> = new Map();
const listeners = new Set<() => void>();
let timerId: ReturnType<typeof setInterval> | null = null;

async function load(): Promise<void> {
  try {
    const response = await apiRequest("/api/device-identities", {
      signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) return;
    const payload = (await response.json()) as { identities?: DeviceIdentity[] };
    snapshot = identitiesByAddress(payload.identities ?? []);
    for (const listener of listeners) listener();
  } catch {
    // Keep what we had: a busy moment is not every device forgetting its name.
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (timerId === null) {
    void load();
    timerId = setInterval(() => void load(), REFRESH_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timerId !== null) {
      clearInterval(timerId);
      timerId = null;
    }
  };
}

function getSnapshot(): Map<string, DeviceIdentity> {
  return snapshot;
}

/** Every announcement, by IPv4 address — for a list that names many devices at once. */
export function useDeviceIdentities(): Map<string, DeviceIdentity> {
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** What the device at this address announced, if it announced anything. */
export function useDeviceIdentity(ipAddress: string | undefined): DeviceIdentity | undefined {
  const identities = useSyncExternalStore(subscribe, getSnapshot);
  return ipAddress ? identities.get(ipAddress) : undefined;
}
