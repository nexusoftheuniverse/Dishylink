import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RollingLog, describeValue, redact, teeConsole } from "./appLog";

const tempLog = () => join(mkdtempSync(join(tmpdir(), "dishylink-log-")), "logs", "dishylink.log");

describe("redact", () => {
  it("removes a JWT wherever it appears", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N";
    expect(redact(`refresh failed with ${jwt} attached`)).toBe(
      "refresh failed with [redacted-token] attached",
    );
  });

  it("removes bearer tokens and cookie headers", () => {
    expect(redact("Authorization: Bearer abc123def456ghi")).not.toContain("abc123def456ghi");
    expect(redact("cookie: Starlink.Com.Access.V1=abcdefgh; other=1")).toBe("cookie: [redacted]");
    expect(redact('set-cookie: "x=secretvalue; Path=/"')).toBe("set-cookie: [redacted]");
  });

  it("removes values whose key names a secret, in any of the usual shapes", () => {
    expect(redact("access_token=zzzz1234&user=nate")).toBe("access_token=[redacted]&user=nate");
    expect(redact('{"refreshToken":"zzzz1234","ok":true}')).toBe(
      '{"refreshToken":"[redacted]","ok":true}',
    );
    expect(redact("password: hunter22")).toBe("password: [redacted]");
    expect(redact("sessionId=9f8e7d")).toBe("sessionId=[redacted]");
  });

  it("leaves ordinary messages alone", () => {
    const line = "router client poll now every 2000 ms (slow reply (812 ms))";
    expect(redact(line)).toBe(line);
    expect(redact("Staying signed in works: the token renewal succeeded")).toBe(
      "Staying signed in works: the token renewal succeeded",
    );
  });
});

describe("RollingLog", () => {
  it("writes timestamped lines, marking warnings and errors", () => {
    const path = tempLog();
    const log = new RollingLog(path, 1_000_000, () => Date.UTC(2026, 11, 13, 12, 0, 0));
    log.write("info", "historian", "persisted 1 minute(s)");
    log.write("error", "window", "uncaught error: boom");
    expect(readFileSync(path, "utf8")).toBe(
      "[2026-12-13T12:00:00.000Z] [historian] persisted 1 minute(s)\n" +
        "[2026-12-13T12:00:00.000Z] ERROR [window] uncaught error: boom\n",
    );
  });

  it("never writes a secret", () => {
    const path = tempLog();
    const log = new RollingLog(path);
    log.write("error", "cloud", "renewal failed: cookie: Starlink.Com.Access.V1=abc.def.ghi");
    expect(readFileSync(path, "utf8")).not.toContain("abc.def.ghi");
  });

  it("writes a message repeated among others once, then once per ten minutes with a count", () => {
    const path = tempLog();
    let now = 0;
    const log = new RollingLog(path, 1_000_000, () => now);
    // Two messages taking turns every ten seconds, as a dish poll and an
    // unreachable router do.
    for (let tick = 0; tick < 60; tick += 1) {
      now = tick * 10_000;
      log.write("info", "historian", "recorded 91 event(s) from the dish log");
      log.write("warn", "historian", "router history unreachable: router call budget spent");
    }
    const lines = readFileSync(path, "utf8").trim().split("\n");
    // 0 s: both written. 600 s (tick 60) would be next, outside this run.
    expect(lines).toHaveLength(2);

    now = 600_000;
    log.write("warn", "historian", "router history unreachable: router call budget spent");
    const latest = readFileSync(path, "utf8").trim().split("\n").at(-1);
    expect(latest).toContain("router call budget spent (also 59 more time(s) since");
  });

  it("writes a different message straight away", () => {
    const path = tempLog();
    const log = new RollingLog(path, 1_000_000, () => 0);
    log.write("error", "main", "dish unreachable");
    log.write("info", "main", "dish back");
    log.write("error", "main", "dish unreachable");
    expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(2);
  });

  it("rotates to one older file at its size cap", () => {
    const path = tempLog();
    let now = 0;
    const log = new RollingLog(path, 200, () => (now += 601_000));
    for (let i = 0; i < 20; i += 1) log.write("info", "historian", `line ${i} ${"x".repeat(20)}`);
    expect(existsSync(`${path}.1`)).toBe(true);
    expect(existsSync(`${path}.2`)).toBe(false);
    expect(readFileSync(path, "utf8").length).toBeLessThan(400);
  });

  it("caps one runaway entry", () => {
    const path = tempLog();
    new RollingLog(path).write("error", "window", "y".repeat(50_000));
    expect(readFileSync(path, "utf8").length).toBeLessThan(8_200);
  });

  it("hands back the newest lines, whole, reaching into the rotated file when short", () => {
    const path = tempLog();
    let now = 0;
    const log = new RollingLog(path, 300, () => (now += 601_000));
    for (let i = 0; i < 30; i += 1) log.write("info", "historian", `entry ${i}`);
    const tail = log.tail(500);
    expect(tail.endsWith("entry 29\n")).toBe(true);
    expect(tail.length).toBeLessThanOrEqual(500);
    expect(tail.startsWith("[")).toBe(true);
    // More than the current file alone holds: the rotated file contributed.
    expect(tail.length).toBeGreaterThan(readFileSync(path, "utf8").length);
  });

  it("does not throw when it cannot write", () => {
    const log = new RollingLog(() => {
      throw new Error("no logs folder yet");
    });
    expect(() => log.write("error", "main", "early fault")).not.toThrow();
    expect(log.tail()).toBe("");
  });
});

describe("teeConsole", () => {
  const original = { ...console };
  afterEach(() => Object.assign(console, original));

  it("copies console output into the log, keeping the message's own source tag", () => {
    const path = tempLog();
    const log = new RollingLog(path);
    const quiet = () => {};
    Object.assign(console, { log: quiet, info: quiet, warn: quiet, error: quiet });
    teeConsole(log);
    console.log("[historian] router client poll now every 1000 ms (no reply)");
    console.error("unprefixed", new Error("boom"));
    const text = readFileSync(path, "utf8");
    expect(text).toContain("[historian] router client poll now every 1000 ms (no reply)");
    expect(text).toMatch(/ERROR \[main\] unprefixed Error: boom/);
  });
});

describe("describeValue", () => {
  it("includes an error's code and stack", () => {
    const error = Object.assign(new Error("connect failed"), { code: "ECONNREFUSED" });
    expect(describeValue(error)).toMatch(/^ECONNREFUSED Error: connect failed/);
  });

  it("writes objects as JSON and survives ones that cannot be", () => {
    expect(describeValue({ a: 1 })).toBe('{"a":1}');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(describeValue(circular)).toBe("[object Object]");
  });
});
