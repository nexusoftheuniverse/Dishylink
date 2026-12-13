import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import { formatDurationMs, formatThroughput, formatThroughputTick } from "./format";

// Echoes the key and its values, so a test reads exactly what was handed to the catalog.
const t = ((key: string, values?: Record<string, unknown>) =>
  `${key}${values ? JSON.stringify(values) : ""}`) as unknown as TFunction;

describe("formatThroughput", () => {
  it("rolls a figure that rounds to 1000 kbps up to Mbps", () => {
    expect(formatThroughput(999_600)).toEqual({ value: "1.0", unit: "Mbps" });
  });

  it("rolls a figure that rounds to 1000 Mbps up to Gbps", () => {
    expect(formatThroughput(999_960_000)).toEqual({ value: "1.00", unit: "Gbps" });
  });

  it("keeps ordinary figures in their own unit", () => {
    expect(formatThroughput(0)).toEqual({ value: "0", unit: "kbps" });
    expect(formatThroughput(268_000)).toEqual({ value: "268", unit: "kbps" });
    expect(formatThroughput(150_400_000)).toEqual({ value: "150.4", unit: "Mbps" });
    expect(formatThroughput(2_000_000_000)).toEqual({ value: "2.00", unit: "Gbps" });
  });

  it("gives an axis tick in the rolled-over unit", () => {
    expect(formatThroughputTick(999_600)).toBe("1M");
  });
});

describe("formatDurationMs", () => {
  it("never shows 60 seconds inside a minute", () => {
    expect(formatDurationMs(119_700, t)).toBe('time.spanMinutesSeconds{"minutes":2,"seconds":0}');
  });

  it("rolls 59.96 s on to minutes rather than reading 60.0 s", () => {
    expect(formatDurationMs(59_960, t)).toBe('time.spanMinutesSeconds{"minutes":1,"seconds":0}');
  });

  it("rolls 999.6 ms on to seconds rather than reading 1000 ms", () => {
    expect(formatDurationMs(999.6, t)).toBe("1.0 s");
  });

  it("keeps ordinary durations as they were", () => {
    expect(formatDurationMs(420, t)).toBe("420 ms");
    expect(formatDurationMs(12_340, t)).toBe("12.3 s");
    expect(formatDurationMs(125_000, t)).toBe('time.spanMinutesSeconds{"minutes":2,"seconds":5}');
  });
});
