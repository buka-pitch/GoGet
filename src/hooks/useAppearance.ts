import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import type { Appearance } from "../types";

const STORAGE_KEY = "goget.appearance";

function readStored(): Appearance {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === "system" || raw === "dark" || raw === "light") return raw;
  } catch {
    /* storage can be unavailable in hardened webviews */
  }
  return "system";
}

const isTauri = (): boolean =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/**
 * Appearance is instant: data-theme is set on <html>, and the native window
 * theme follows so the OS frame and menus match. Default is the OS setting.
 */
export function useAppearance() {
  const [appearance, setAppearanceState] = useState<Appearance>(readStored);
  const [systemDark, setSystemDark] = useState(() =>
    window.matchMedia("(prefers-color-scheme: dark)").matches,
  );

  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  const resolved = appearance === "system" ? (systemDark ? "dark" : "light") : appearance;

  // Theme switching is instant: suppress hover/dialog transitions for the
  // one style recalculation that applies the new token values.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.add("theme-switching");
    root.dataset.theme = resolved;
    void root.offsetWidth;
    root.classList.remove("theme-switching");
  }, [resolved]);

  useEffect(() => {
    if (!isTauri()) return;
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
      const win = getCurrentWindow();
      void win.setTheme(resolved).catch(() => {
        /* the frame keeps its OS theme if the call is unavailable */
      });
      void win
        .setBackgroundColor(resolved === "light" ? "#f0f2f5" : "#0d0f13")
        .catch(() => {
          /* older runtimes may not support setting the window background */
        });
    });
  }, [resolved]);

  const setAppearance = useCallback((next: Appearance) => {
    setAppearanceState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
  }, []);

  return { appearance, resolved, setAppearance };
}
