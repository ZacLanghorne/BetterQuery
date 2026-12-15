import { create } from "zustand";
import type { SqlFormatterOptions } from "../lib/bq-sql-formatter";
import { pathsEqual } from "../lib/path-utils";
import { tauriApi } from "../lib/tauri-api";
import type {
  AppSettings,
  ColumnAutocompleteOrder,
  CopilotInlineTriggerMode,
} from "../types/ipc";

export type { ColumnAutocompleteOrder, CopilotInlineTriggerMode };
export type ThemePreference = "dark" | "dark-modern" | "light" | "system";
export type EffectiveTheme = "dark" | "dark-modern" | "light";

export const EDITOR_FONT_SIZE_MIN = 10;
export const EDITOR_FONT_SIZE_MAX = 24;
export const EDITOR_FONT_SIZE_DEFAULT = 13.5;

export function clampEditorFontSize(size: number): number {
  if (!Number.isFinite(size)) return EDITOR_FONT_SIZE_DEFAULT;
  const rounded = Math.round(size * 2) / 2;
  return Math.max(EDITOR_FONT_SIZE_MIN, Math.min(EDITOR_FONT_SIZE_MAX, rounded));
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  costPerTibUsd: 6.25,
  defaultMaxBytesBilled: null,
  defaultRowLimit: 200,
  theme: "dark",
  lastWorkspaceFolder: null,
  recentFolders: [],
  editorFontSize: 13.5,
  editorTabSize: 2,
  editorWordWrap: false,
  editorShowMinimap: false,
  editorFontLigatures: true,
  editorAutocomplete: true,
  autocompleteColumnOrder: "schema",
  autocompleteDebounceMs: 0,
  autoCapitalizeKeywords: false,
  editorRenderMarkdown: true,
  formatterKeywordCase: "upper",
  formatterFunctionCase: "upper",
  formatterIndentSize: 2,
  formatterCommaStyle: "trailing",
  formatterBreakLogicalOperators: false,
  formatterCustomConfig: null,
  autoDryRun: true,
  dryRunDebounceMs: 600,
  confirmBeforeExceedingGuard: true,
  maxResultTabs: 20,
  edaAutoRunMaxBytes: 1_073_741_824,
  autoSaveOnRun: false,
  formatOnSave: false,
  restoreLastWorkspaceFolder: true,
  confirmCloseDirtyTab: true,
  autoCheckUpdates: true,
  skippedUpdateVersion: null,
  copilotEnabled: false,
  copilotInlineEnabled: true,
  copilotInlineTriggerMode: "auto",
  copilotInlineDebounceMs: 0,
  copilotChatModel: null,
  copilotShareSchemaContext: true,
  copilotIncludeViewDefinitions: true,
  copilotEnterpriseUri: null,
  copilotServerPath: null,
};

export function formatterOptionsFromSettings(
  settings: AppSettings
): SqlFormatterOptions {
  return {
    keywordCase: settings.formatterKeywordCase ?? "upper",
    functionCase: settings.formatterFunctionCase ?? "upper",
    indentSize: settings.formatterIndentSize ?? 2,
    commaStyle: settings.formatterCommaStyle ?? "trailing",
    breakLogicalOperators: settings.formatterBreakLogicalOperators ?? false,
    customConfigJson: settings.formatterCustomConfig ?? null,
  };
}

export function resolveEffectiveTheme(pref: string): EffectiveTheme {
  if (pref === "light") return "light";
  if (pref === "dark-modern") return "dark-modern";
  if (pref === "system" && typeof window !== "undefined") {
    return window.matchMedia("(prefers-color-scheme: light)").matches
      ? "light"
      : "dark";
  }
  return "dark";
}

export function applyThemeToDocument(pref: string): EffectiveTheme {
  const effective = resolveEffectiveTheme(pref);
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.classList.remove("dark", "dark-modern", "light");
    root.classList.add(effective);
  }
  if (typeof tauriApi?.setWindowTheme === "function") {
    void Promise.resolve(tauriApi.setWindowTheme(effective)).catch(() => {});
  }
  return effective;
}

interface SettingsState {
  settings: AppSettings;
  effectiveTheme: EffectiveTheme;
  loaded: boolean;
  init: () => Promise<void>;
  updateSettings: (next: AppSettings) => Promise<void>;
  setEditorFontSize: (size: number) => Promise<number>;
  adjustEditorFontSize: (delta: number) => Promise<number>;
  resetEditorFontSize: () => Promise<number>;
  cycleTheme: () => Promise<void>;
  recordWorkspaceFolder: (folderPath: string | null) => Promise<void>;
}

let mediaListenerBound = false;
let fontSizeSaveSeq = 0;

export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: { ...DEFAULT_APP_SETTINGS },
  effectiveTheme: "dark",
  loaded: false,

  init: async () => {
    try {
      const raw = await tauriApi.getSettings();
      const merged: AppSettings = {
        ...DEFAULT_APP_SETTINGS,
        ...raw,
        lastWorkspaceFolder: raw.lastWorkspaceFolder ?? null,
        recentFolders: raw.recentFolders ?? [],
      };
      const effectiveTheme = applyThemeToDocument(merged.theme);
      set({
        settings: merged,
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
    const merged: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      ...saved,
      lastWorkspaceFolder: saved.lastWorkspaceFolder ?? null,
      recentFolders: saved.recentFolders ?? [],
    };
    const effectiveTheme = applyThemeToDocument(merged.theme);
    set({ settings: merged, effectiveTheme });
  },

  setEditorFontSize: async (size) => {
    const clamped = clampEditorFontSize(size);
    const current = get().settings;
    if (current.editorFontSize === clamped) {
      return clamped;
    }
    const next: AppSettings = { ...current, editorFontSize: clamped };
    set({ settings: next });

    const seq = ++fontSizeSaveSeq;
    try {
      const saved = await tauriApi.updateSettings(next);
      if (seq === fontSizeSaveSeq) {
        const merged: AppSettings = {
          ...DEFAULT_APP_SETTINGS,
          ...saved,
          lastWorkspaceFolder: saved.lastWorkspaceFolder ?? null,
          recentFolders: saved.recentFolders ?? [],
        };
        const effectiveTheme = applyThemeToDocument(merged.theme);
        set({ settings: merged, effectiveTheme });
      }
    } catch {
      // keep optimistic editor font size in memory
    }
    return clamped;
  },

  adjustEditorFontSize: async (delta) => {
    const base = get().settings.editorFontSize || EDITOR_FONT_SIZE_DEFAULT;
    return get().setEditorFontSize(base + delta);
  },

  resetEditorFontSize: async () => {
    return get().setEditorFontSize(EDITOR_FONT_SIZE_DEFAULT);
  },

  cycleTheme: async () => {
    const current = get().settings;
    const order: ThemePreference[] = ["dark", "dark-modern", "light", "system"];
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
