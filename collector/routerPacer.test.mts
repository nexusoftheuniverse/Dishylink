import { describe, expect, it } from "vitest";
import {
  BASE_INTERVAL_MS,
  HEALTHY_REPLIES_TO_RECOVER,
  INTERVAL_STEPS_MS,
  MAX_INTERVAL_MS,
  RouterPacer,
} from "./routerPacer.mts";

const prompt = { ok: true, durationMs: 7 };
const failed = { ok: false, durationMs: 4_000 };

describe("RouterPacer", () => {
  it("polls at two requests a second while the router answers promptly", () => {
    const pacer = new RouterPacer();
    for (let i = 0; i < 100; i += 1) pacer.observe(prompt);
    expect(pacer.intervalMs()).toBe(500);
  });

  it("stays fast enough to catch every ~1005 ms counter step at its normal rate", () => {
    expect(BASE_INTERVAL_MS * 2).toBeLessThanOrEqual(1_005);
  });

  it("backs off one step per failed reply, up to its slowest rate", () => {
    const pacer = new RouterPacer();
    pacer.observe(failed);
    expect(pacer.intervalMs()).toBe(1_000);
    pacer.observe(failed);
    expect(pacer.intervalMs()).toBe(2_000);
    for (let i = 0; i < 10; i += 1) pacer.observe(failed);
    expect(pacer.intervalMs()).toBe(MAX_INTERVAL_MS);
  });

  it("shrugs off one slow reply among prompt ones, as a Router 4 gives about once a minute", () => {
    const pacer = new RouterPacer();
    for (let minute = 0; minute < 10; minute += 1) {
      for (let i = 0; i < 100; i += 1) pacer.observe(prompt);
      pacer.observe({ ok: true, durationMs: 807 });
    }
    expect(pacer.intervalMs()).toBe(BASE_INTERVAL_MS);
  });

  it("backs off once slow replies come two in a row", () => {
    const pacer = new RouterPacer();
    pacer.observe({ ok: true, durationMs: 764 });
    expect(pacer.intervalMs()).toBe(500);
    pacer.observe({ ok: true, durationMs: 850 });
    expect(pacer.intervalMs()).toBe(1_000);
    // The count starts again: one more slow reply alone does not step again.
    pacer.observe({ ok: true, durationMs: 900 });
    expect(pacer.intervalMs()).toBe(1_000);
  });

  it("never backs off past the gap the throughput tracker can still measure across", () => {
    // core/throughputTracker.ts treats a gap over 15 s as unobserved time.
    expect(MAX_INTERVAL_MS).toBeLessThan(15_000);
  });

  it("eases back one step at a time after a run of prompt replies", () => {
    const pacer = new RouterPacer();
    for (let i = 0; i < 10; i += 1) pacer.observe(failed);
    for (let step = INTERVAL_STEPS_MS.length - 2; step >= 0; step -= 1) {
      for (let i = 0; i < HEALTHY_REPLIES_TO_RECOVER - 1; i += 1) pacer.observe(prompt);
      expect(pacer.intervalMs()).toBe(INTERVAL_STEPS_MS[step + 1]);
      pacer.observe(prompt);
      expect(pacer.intervalMs()).toBe(INTERVAL_STEPS_MS[step]);
    }
  });

  it("starts the recovery count over when the router struggles again", () => {
    const pacer = new RouterPacer();
    pacer.observe(failed);
    for (let i = 0; i < HEALTHY_REPLIES_TO_RECOVER - 1; i += 1) pacer.observe(prompt);
    pacer.observe(failed);
    for (let i = 0; i < HEALTHY_REPLIES_TO_RECOVER - 1; i += 1) pacer.observe(prompt);
    expect(pacer.intervalMs()).toBe(2_000);
  });

  it("reports each change of rate, and only changes", () => {
    const changes: Array<[number, string]> = [];
    const pacer = new RouterPacer((interval, reason) => changes.push([interval, reason]));
    pacer.observe(prompt);
    pacer.observe(failed);
    for (let i = 0; i < 10; i += 1) pacer.observe(failed);
    expect(changes).toEqual([
      [1_000, "no reply"],
      [2_000, "no reply"],
      [5_000, "no reply"],
    ]);
  });

  it("starts each poll on the interval, counting the time the last one took", () => {
    const pacer = new RouterPacer();
    expect(pacer.delayAfter(7)).toBe(493);
    expect(pacer.delayAfter(900)).toBe(0);
  });
});
