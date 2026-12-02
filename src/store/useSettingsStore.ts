import { create } from "zustand";
import { pathsEqual } from "../lib/path-utils";
import { tauriApi } from "../lib/tauri-api";
import type { AppSettings } from "../types/ipc";

export type ThemePreference = "dark" | "light" | "system";

export function resolveEffectiveTheme(pref: string): "dark" | "light" {
  if (pref === "light") return "light";
  if (pref === "system" && typeof window !== "undefined") {
    return window.matchMedia("(prefers-color-scheme: light)").matches
      ? "light"
      : "dark";
  }
  return "dark";
}

export function applyThemeToDocument(pref: string): "dark" | "light" {
  const effective = resolveEffectiveTheme(pref);
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.classList.remove("dark", "light");
    root.classList.add(effective);
  }
  return effective;
}

interface SettingsState {
  settings: AppSettings;
  effectiveTheme: "dark" | "light";
  loaded: boolean;
  init: () => Promise<void>;
  updateSettings: (next: AppSettings) => Promise<void>;
  cycleTheme: () => Promise<void>;
  recordWorkspaceFolder: (folderPath: string | null) => Promise<void>;
}

let mediaListenerBound = false;

export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: {
    costPerTibUsd: 6.25,
    defaultMaxBytesBilled: null,
    defaultRowLimit: 200,
    theme: "dark",
    lastWorkspaceFolder: null,
    recentFolders: [],
  },
  effectiveTheme: "dark",
  loaded: false,

  init: async () => {
    try {
      const settings = await tauriApi.getSettings();
      const effectiveTheme = applyThemeToDocument(settings.theme);
      set({
        settings: {
          ...settings,
          lastWorkspaceFolder: settings.lastWorkspaceFolder ?? null,
          recentFolders: settings.recentFolders ?? [],
        },
        effectiveTheme,
        loaded: true,
      });
    } catch {
      const effectiveTheme = applyThemeToDocument(get().settings.theme);
      set({ effectiveTheme, loaded: true });
    }

    if (!mediaListenerBound && typeof window !== "undefined") {
      mediaListenerBound = true;
      const mq = window.matchMedia("(prefers-color-scheme: light)");
      mq.addEventListener("change", () => {
        const current = get().settings.theme;
        if (current === "system") {
          set({ effectiveTheme: applyThemeToDocument("system") });
        }
      });
    }
  },

  updateSettings: async (next) => {
    const saved = await tauriApi.updateSettings(next);
    const effectiveTheme = applyThemeToDocument(saved.theme);
    set({ settings: saved, effectiveTheme });
  },

  cycleTheme: async () => {
    const current = get().settings;
    const order: ThemePreference[] = ["dark", "light", "system"];
    const idx = order.indexOf(current.theme as ThemePreference);
    const nextTheme = order[(idx + 1) % order.length];
    await get().updateSettings({ ...current, theme: nextTheme });
  },

  recordWorkspaceFolder: async (folderPath) => {
    const current = get().settings;
    let recent = current.recentFolders ?? [];
    if (folderPath) {
      recent = [
        folderPath,
        ...recent.filter((p) => !pathsEqual(p, folderPath)),
      ].slice(0, 5);
    }
    await get().updateSettings({
      ...current,
      lastWorkspaceFolder: folderPath,
      recentFolders: recent,
    });
  },
}));
