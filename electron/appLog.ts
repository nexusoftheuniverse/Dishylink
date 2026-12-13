// One log file for everything the desktop app has to say about itself: the main
// process's faults, the embedded history recorder's messages, and errors from the
// window. On macOS the recorder runs under launchd, which keeps its stdout in a
// file; inside the app — and so on every Windows install — that output went
// nowhere, and neither did a window's errors. This is the file a bug report reads.
//
// It lives in the OS's log folder for the app (on Windows
// %APPDATA%\Dishylink\logs\dishylink.log), is capped, and keeps one older file
// beside it, so it can run for months without anyone tending it.
//
// Nothing secret may reach it. The starlink.com session and its tokens pass
// through this process, and a log is exactly the file that gets pasted into a bug
// report, so every line is scrubbed of anything shaped like a credential before it
// is written.

import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";

/** Size at which the file is rotated: weeks of the recorder's roughly
 *  one-line-a-minute output, small enough to open in Notepad. */
export const MAX_LOG_BYTES = 5 * 1024 * 1024;
/** Longest single entry kept: one runaway message cannot crowd the rest out. */
export const MAX_ENTRY_CHARS = 8_000;
/**
 * An identical message seen again within this long is counted rather than written.
 * Messages from different polls interleave ("dish log …", "router unreachable …",
 * every ten seconds each), so a repeat is recognised among recent messages, not
 * only as the line just before.
 */
export const REPEAT_WINDOW_MS = 10 * 60_000;
/** Distinct recent messages remembered for that; the oldest is forgotten first. */
const MAX_REMEMBERED = 200;

export type LogLevel = "info" | "warn" | "error";

/**
 * Removes anything shaped like a credential: JWTs, bearer tokens, cookie headers,
 * and key=value pairs whose key names a secret. Over-eager on purpose — a log
 * missing a harmless value costs nothing, a log carrying a live session token is
 * a stolen account.
 */
export function redact(text: string): string {
  return (
    text
      // JSON Web Tokens, wherever they appear.
      .replace(/\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]+/g, "[redacted-token]")
      .replace(/\b(bearer)\s+[\w.~+/=-]{8,}/gi, "$1 [redacted]")
      // Cookie and Set-Cookie headers: everything to the end of the line.
      .replace(/\b(set-cookie|cookie)(["']?\s*[:=]\s*)[^\n]*/gi, "$1$2[redacted]")
      // key: value / key=value / "key":"value" where the key names a secret.
      .replace(
        /\b([\w-]*(?:token|secret|password|passwd|session|authorization|api[_-]?key)[\w-]*)(["']?\s*[:=]\s*["']?)[^\s"',;}&]+/gi,
        "$1$2[redacted]",
      )
  );
}

/** One value as text: an Error with its stack, an object as JSON, the rest as is. */
export function describeValue(value: unknown): string {
  if (value instanceof Error) {
    const code = (value as NodeJS.ErrnoException).code;
    return `${code ? `${code} ` : ""}${value.stack ?? `${value.name}: ${value.message}`}`;
  }
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export class RollingLog {
  /** Recently written messages: when each was last written, and how many times it
   *  has come again since without being written. */
  private recent = new Map<string, { writtenAtMs: number; suppressed: number }>();

  /** `filePath` may be a function: the OS's log folder can only be asked for once
   *  the app has started, and a fault before then still wants writing down. */
  constructor(
    private readonly filePathOf: string | (() => string),
    private readonly maxBytes = MAX_LOG_BYTES,
    private readonly now: () => number = Date.now,
  ) {}

  get path(): string {
    return typeof this.filePathOf === "string" ? this.filePathOf : this.filePathOf();
  }

  /** Never throws: a log that cannot be written must not take the app down with it. */
  write(level: LogLevel, source: string, message: string): void {
    try {
      const cleaned = redact(message).slice(0, MAX_ENTRY_CHARS);
      const key = `${level} ${source} ${cleaned}`;
      const nowMs = this.now();
      const seen = this.recent.get(key);
      if (seen && nowMs - seen.writtenAtMs < REPEAT_WINDOW_MS) {
        seen.suppressed += 1;
        return;
      }
      const tag = level === "info" ? "" : ` ${level.toUpperCase()}`;
      const repeats =
        seen && seen.suppressed > 0
          ? ` (also ${seen.suppressed} more time(s) since ${new Date(seen.writtenAtMs).toISOString()})`
          : "";
      this.append(`${this.stamp(nowMs)}${tag} [${source}] ${cleaned}${repeats}`);
      // Re-inserted, so the map's order is oldest-written first.
      this.recent.delete(key);
      this.recent.set(key, { writtenAtMs: nowMs, suppressed: 0 });
      if (this.recent.size > MAX_REMEMBERED) {
        this.recent.delete(this.recent.keys().next().value as string);
      }
    } catch {
      // Nowhere to write it is not itself worth bringing the app down for.
    }
  }

  /** The newest part of the log, for pasting into a bug report. Includes the end
   *  of the rotated file when the current one is short, so a crash just before a
   *  rotation is not lost. */
  tail(maxChars = 60_000): string {
    const read = (path: string) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return "";
      }
    };
    let filePath: string;
    try {
      filePath = this.path;
    } catch {
      return "";
    }
    let text = read(filePath);
    if (text.length < maxChars) text = read(`${filePath}.1`) + text;
    if (text.length <= maxChars) return text;
    const cut = text.slice(-maxChars);
    // Start on a whole line.
    const firstBreak = cut.indexOf("\n");
    return firstBreak >= 0 ? cut.slice(firstBreak + 1) : cut;
  }

  private stamp(nowMs: number): string {
    return `[${new Date(nowMs).toISOString()}]`;
  }

  private append(line: string): void {
    const filePath = this.path;
    mkdirSync(dirname(filePath), { recursive: true });
    try {
      if (statSync(filePath).size >= this.maxBytes) renameSync(filePath, `${filePath}.1`);
    } catch {
      // No file yet.
    }
    appendFileSync(filePath, `${line}\n`);
  }
}

/**
 * Copies everything written to the console into the log as well. The recorder runs
 * in this process and reports through console.log, so this is what catches it,
 * along with anything else in main that only ever printed.
 */
export function teeConsole(log: RollingLog): void {
  const levels: [keyof Pick<Console, "log" | "info" | "warn" | "error">, LogLevel][] = [
    ["log", "info"],
    ["info", "info"],
    ["warn", "warn"],
    ["error", "error"],
  ];
  for (const [method, level] of levels) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]) => {
      original(...args);
      const text = args.map(describeValue).join(" ");
      // Messages carry their own "[historian]"/"[main]" prefix; keep it as the source.
      const match = /^\[([\w-]+)\]\s*/.exec(text);
      log.write(level, match ? match[1] : "main", match ? text.slice(match[0].length) : text);
    };
  }
}
