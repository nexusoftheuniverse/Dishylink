import { useCallback, useEffect, useState } from "react";
import {
  DARK_SCHEME_QUERY,
  THEME_STORAGE_KEY,
  nextTheme,
  readTheme,
  resolveTheme,
  type ThemeName,
} from "../lib/theme";

/** Paints the resolved theme and tells the desktop host, whose window controls
 *  are drawn over the top bar on Windows and Linux and must stay legible on it. */
function applyTheme(theme: ThemeName): void {
  const resolved = resolveTheme(theme);
  document.documentElement.dataset.theme = resolved;
  window.dishlink?.setTitleBarTheme?.(resolved === "light" ? "light" : "dark");
}

export function useTheme(): { theme: ThemeName; cycleTheme: () => void } {
  const [theme, setTheme] = useState<ThemeName>(readTheme);

  useEffect(() => {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
    applyTheme(theme);
    if (theme !== "system") return;
    const darkScheme = window.matchMedia(DARK_SCHEME_QUERY);
    const followSystem = () => applyTheme("system");
    darkScheme.addEventListener("change", followSystem);
    return () => darkScheme.removeEventListener("change", followSystem);
  }, [theme]);

  return { theme, cycleTheme: useCallback(() => setTheme(nextTheme), []) };
}
