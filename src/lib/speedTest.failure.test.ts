// A test run while the link is down, or against an endpoint that refuses it, must
// fail as one failure, not as a storm of retries or a speed for bytes that were
// never throughput.

import { afterEach, describe, expect, it, vi } from "vitest";
import { measureUpload, runSpeedTest } from "./speedTest";

/** An XMLHttpRequest that fails the way an offline one does: an `error`, then
 *  `loadend`, on the next turn of the event loop and with nothing sent. */
class OfflineXhr {
  static created = 0;
  status = 0;
  timeout = 0;
  upload = { addEventListener: () => {} };
  private listeners = new Map<string, Array<() => void>>();
  constructor() {
    OfflineXhr.created += 1;
  }
  open() {}
  abort() {}
  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  send() {
    setTimeout(() => {
      for (const type of ["error", "loadend"])
        for (const listener of this.listeners.get(type) ?? []) listener();
    }, 0);
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  OfflineXhr.created = 0;
});

describe("speed test against a failing link", () => {
  it("ends each upload stream on its first failure rather than retrying it", async () => {
    vi.stubGlobal("XMLHttpRequest", OfflineXhr);
    const controller = new AbortController();
    const upload = measureUpload(() => {}, controller.signal).catch(() => null);
    await new Promise((resolve) => setTimeout(resolve, 300));
    controller.abort();
    await upload;
    // One attempt per stream. Before, each stream re-sent the instant the last
    // send failed, for as long as the phase clock ran.
    expect(OfflineXhr.created).toBe(6);
  });

  it("does not count a refused download's error page as throughput", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 429,
        body: {
          getReader: () => {
            let sent = false;
            return {
              read: async () => {
                if (sent) return { done: true, value: undefined };
                sent = true;
                return { done: false, value: new Uint8Array(50_000) };
              },
            };
          },
        },
      })),
    );
    const phases: string[] = [];
    await runSpeedTest((progress) => phases.push(progress.phase));
    expect(phases.at(-1)).toBe("error");
  });
});
