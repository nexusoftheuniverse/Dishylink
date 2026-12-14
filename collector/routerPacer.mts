/**
 * How fast to ask the router for its client list, adjusted by how the router is
 * answering.
 *
 * The router is a small embedded box that has rebooted under ordinary load, and
 * the client poll is the chattiest thing this process sends it. A router that is
 * struggling says so before it falls over: replies slow down, then start failing.
 * The pacer listens for that and backs off, then eases back to the normal rate
 * once the router has answered promptly for a while.
 *
 * The normal rate is 500 ms: two polls per ~1005 ms counter refresh still catches
 * every edge (see core/throughputTracker.ts), at 2 requests a second rather than
 * the 5 that 200 ms cost. The slowest rate stays well inside the tracker's
 * MAX_POLL_GAP_MS, so per-device totals stay exact while backed off; only the
 * per-second detail coarsens, which is the right trade on a router under strain.
 */

/** The rates the pacer steps between, from normal to most backed off. */
export const INTERVAL_STEPS_MS = [500, 1_000, 2_000, 5_000] as const;
export const BASE_INTERVAL_MS = INTERVAL_STEPS_MS[0];
export const MAX_INTERVAL_MS = INTERVAL_STEPS_MS[INTERVAL_STEPS_MS.length - 1];
/**
 * A reply this slow counts as strain. The client list normally comes back in
 * ~7 ms; one that takes as long as the poll interval itself means the router is
 * busy enough that asking again on schedule only adds to it.
 */
export const SLOW_REPLY_MS = BASE_INTERVAL_MS;
/**
 * Slow replies in a row before the pacer backs off for slowness alone. One slow
 * reply is a hiccup: a Router 4 was seen answering in 0.6–1.1 s about once a
 * minute (2026-12-13), its normal replies taking milliseconds either side. Two in
 * a row is the router staying busy. A failed reply still backs off at once.
 */
export const SLOW_REPLIES_TO_BACK_OFF = 2;
/** Prompt replies in a row before the pacer steps one level back toward normal. */
export const HEALTHY_REPLIES_TO_RECOVER = 20;

export interface PollOutcome {
  ok: boolean;
  durationMs: number;
}

export class RouterPacer {
  private step = 0;
  private healthyStreak = 0;
  private slowStreak = 0;

  constructor(private readonly onChange?: (intervalMs: number, reason: string) => void) {}

  /** The gap to leave between the start of one poll and the start of the next. */
  intervalMs(): number {
    return INTERVAL_STEPS_MS[this.step];
  }

  /** Delay to wait after a poll that took `elapsedMs`, so polls start on the interval. */
  delayAfter(elapsedMs: number): number {
    return Math.max(0, this.intervalMs() - elapsedMs);
  }

  observe({ ok, durationMs }: PollOutcome): void {
    const slow = ok && durationMs >= SLOW_REPLY_MS;
    if (slow) {
      this.slowStreak += 1;
      this.healthyStreak = 0;
      if (this.slowStreak < SLOW_REPLIES_TO_BACK_OFF) return;
    } else if (ok) {
      this.slowStreak = 0;
    }
    if (!ok || slow) {
      this.slowStreak = 0;
      this.healthyStreak = 0;
      if (this.step < INTERVAL_STEPS_MS.length - 1) {
        this.step += 1;
        this.onChange?.(
          this.intervalMs(),
          ok ? `slow reply (${Math.round(durationMs)} ms)` : "no reply",
        );
      }
      return;
    }
    if (this.step === 0) return;
    this.healthyStreak += 1;
    if (this.healthyStreak >= HEALTHY_REPLIES_TO_RECOVER) {
      this.healthyStreak = 0;
      this.step -= 1;
      this.onChange?.(this.intervalMs(), "recovering");
    }
  }
}
