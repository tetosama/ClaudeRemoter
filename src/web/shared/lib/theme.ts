// Light/dark theme preference: stored per browser, applied as data-theme on <html>.
import { useEffect, useState } from "react";

export type ThemePref = "system" | "light" | "dark";

// Read the stored preference, defaulting to following the system.
function readPref(): ThemePref {
  try {
    const value = localStorage.getItem("theme");
    return value === "light" || value === "dark" ? value : "system";
  } catch { return "system"; }
}

// Resolve the preference against the system scheme and set data-theme and the browser chrome colour.
export function applyTheme(pref: ThemePref) {
  const dark = pref === "dark" || (pref === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#0b0b0e" : "#f6f6f3");
}

// Hold the theme preference, persist it and keep "system" in step with OS changes.
export function useTheme() {
  const [pref, setPref] = useState<ThemePref>(readPref);
  useEffect(() => {
    applyTheme(pref);
    try { localStorage.setItem("theme", pref); } catch { /* private mode */ }
    if (pref !== "system") return;
    const media = matchMedia("(prefers-color-scheme: dark)");
    const sync = () => applyTheme("system");
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, [pref]);
  return [pref, setPref] as const;
}
