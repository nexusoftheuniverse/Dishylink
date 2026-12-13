import { afterEach, describe, expect, it } from "vitest";
import { describeError, reportWindowError } from "./errorReport";

describe("describeError", () => {
  it("carries the stack and where the error was caught", () => {
    const text = describeError(new TypeError("x is undefined"), "render error");
    expect(text).toMatch(/^render error: TypeError: x is undefined/);
  });

  it("writes non-errors as text", () => {
    expect(describeError("plain")).toBe("plain");
    expect(describeError({ code: 3 })).toBe('{"code":3}');
  });
});

describe("reportWindowError", () => {
  const globals = globalThis as { window?: unknown };
  afterEach(() => delete globals.window);

  it("hands the error to the desktop bridge when there is one", () => {
    const sent: string[] = [];
    globals.window = { dishlink: { logWindowError: (message: string) => sent.push(message) } };
    reportWindowError(new Error("boom"), "uncaught error");
    expect(sent[0]).toMatch(/^uncaught error: Error: boom/);
  });

  it("does nothing, and never throws, without one", () => {
    globals.window = {};
    expect(() => reportWindowError(new Error("boom"))).not.toThrow();
    globals.window = {
      dishlink: {
        logWindowError: () => {
          throw new Error("bridge gone");
        },
      },
    };
    expect(() => reportWindowError(new Error("boom"))).not.toThrow();
  });
});
