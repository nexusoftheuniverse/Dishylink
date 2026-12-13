import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { AppSettingsTab } from "./AppSettingsTab";
import { setLocale } from "../../lib/locale";
import { readTimeFormat } from "../../lib/timeFormat";

afterEach(() => {
  cleanup();
  delete (window as { dishlink?: unknown }).dishlink;
});

beforeEach(() => {
  localStorage.clear();
  setLocale("en");
});

describe("AppSettingsTab", () => {
  test("renders the language selector and defaults to English", async () => {
    render(<AppSettingsTab clients={[]} />);
    await expect.element(page.getByText("English", { exact: true })).toBeInTheDocument();
    await expect.element(page.getByText("App toolbar", { exact: true })).toBeInTheDocument();
  });

  test("translates settings tab copy when language is set to Spanish", async () => {
    setLocale("es");
    render(<AppSettingsTab clients={[]} />);
    await expect.element(page.getByText("Español", { exact: true })).toBeInTheDocument();
    await expect
      .element(page.getByText("Barra de herramientas", { exact: true }))
      .toBeInTheDocument();
  });

  test("translates settings tab copy when language is set to French", async () => {
    setLocale("fr");
    render(<AppSettingsTab clients={[]} />);
    await expect.element(page.getByText("Français", { exact: true })).toBeInTheDocument();
    await expect.element(page.getByText("Barre d'outils", { exact: true })).toBeInTheDocument();
  });

  test("the time format starts on Automatic and switches the app to a 24-hour clock", async () => {
    render(<AppSettingsTab clients={[]} />);
    await expect
      .element(page.getByText("How times are shown across the app", { exact: true }))
      .toBeInTheDocument();

    await page.getByText("Automatic", { exact: true }).click();
    await page.getByRole("option", { name: "24-hour" }).click();

    expect(readTimeFormat()).toBe("24h");
    await expect.element(page.getByText("24-hour", { exact: true })).toBeInTheDocument();
  });

  test("hides the app log row outside the desktop app", async () => {
    render(<AppSettingsTab clients={[]} />);
    await expect.element(page.getByText("App toolbar", { exact: true })).toBeInTheDocument();
    expect(page.getByText("App log", { exact: true }).query()).toBeNull();
  });

  test("copies the log and opens its folder in the desktop app", async () => {
    let opened = 0;
    let copied = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void (copied = text) },
    });
    (window as { dishlink?: unknown }).dishlink = {
      platform: "win32",
      logTail: async () => "[2026-12-13T12:00:00.000Z] [historian] persisted 1 minute(s)\n",
      openLogFolder: () => void (opened += 1),
    };
    render(<AppSettingsTab clients={[]} />);
    await page.getByRole("button", { name: "Copy log" }).click();
    await expect.element(page.getByText("Copied ✓", { exact: true })).toBeInTheDocument();
    expect(copied).toContain("persisted 1 minute(s)");
    await page.getByRole("button", { name: "Open folder" }).click();
    expect(opened).toBe(1);
  });
});
