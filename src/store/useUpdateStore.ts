import { create } from "zustand";
import { normalizeIpcError, tauriApi } from "../lib/tauri-api";
import type { AppAboutInfo, UpdateCheckResult } from "../types/ipc";
import { useSettingsStore } from "./useSettingsStore";

export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const LAST_UPDATE_CHECK_STORAGE_KEY = "betterquery.lastUpdateCheckAt";

export function shouldRunAutoUpdateCheck(
  autoCheckEnabled: boolean,
  lastCheckedAtMs: number | null,
  nowMs: number,
  intervalMs = UPDATE_CHECK_INTERVAL_MS
): boolean {
  if (!autoCheckEnabled) return false;
  if (
    lastCheckedAtMs === null ||
    !Number.isFinite(lastCheckedAtMs) ||
    lastCheckedAtMs <= 0
  ) {
    return true;
  }
  return nowMs - lastCheckedAtMs >= intervalMs;
}

export function isUpdateVisibleInHeader(
  result: UpdateCheckResult | null,
  skippedVersion: string | null | undefined
): boolean {
  if (!result || !result.updateAvailable) return false;
  const skipped = skippedVersion?.trim();
  if (skipped && skipped === result.latestVersion.trim()) {
    return false;
  }
  return true;
}

function readLastCheckedAt(): number | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(LAST_UPDATE_CHECK_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function writeLastCheckedAt(nowMs: number): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(LAST_UPDATE_CHECK_STORAGE_KEY, String(Math.floor(nowMs)));
  } catch {
    // Ignore storage errors
  }
}

interface UpdateState {
  aboutInfo: AppAboutInfo | null;
  updateResult: UpdateCheckResult | null;
  checking: boolean;
  error: string | null;
  launchingUpgrade: boolean;

  loadAboutInfo: () => Promise<AppAboutInfo | null>;
  checkForUpdates: (options?: {
    manual?: boolean;
  }) => Promise<UpdateCheckResult | null>;
  runStartupCheck: () => Promise<void>;
  skipVersion: (version: string) => Promise<void>;
  launchWingetUpgrade: () => Promise<string>;
}

export const useUpdateStore = create<UpdateState>((set, get) => ({
  aboutInfo: null,
  updateResult: null,
  checking: false,
  error: null,
  launchingUpgrade: false,

  loadAboutInfo: async () => {
    const existing = get().aboutInfo;
    if (existing) return existing;
    try {
      const info = await tauriApi.appGetAboutInfo();
      set({ aboutInfo: info });
      return info;
    } catch {
      return null;
    }
  },

  checkForUpdates: async (options) => {
    const manual = options?.manual ?? false;
    if (get().checking) {
      return get().updateResult;
    }
    set((prev) => ({
      checking: true,
      error: manual ? null : prev.error,
    }));
    try {
      const result = await tauriApi.appCheckUpdate();
      writeLastCheckedAt(Date.now());
      set({ updateResult: result, checking: false, error: null });
      return result;
    } catch (err) {
      if (manual) {
        set({
          checking: false,
          error: normalizeIpcError(err).message,
        });
      } else {
        set({ checking: false });
      }
      return null;
    }
  },

  runStartupCheck: async () => {
    await get().loadAboutInfo();
    const { autoCheckUpdates } = useSettingsStore.getState().settings;
    const lastCheckedAt = readLastCheckedAt();
    if (!shouldRunAutoUpdateCheck(autoCheckUpdates, lastCheckedAt, Date.now())) {
      return;
    }
    await get().checkForUpdates({ manual: false });
  },

  skipVersion: async (version) => {
    const trimmed = version.trim();
    if (!trimmed) return;
    const settings = useSettingsStore.getState().settings;
    await useSettingsStore.getState().updateSettings({
      ...settings,
      skippedUpdateVersion: trimmed,
    });
  },

  launchWingetUpgrade: async () => {
    if (get().launchingUpgrade) {
      throw new Error("WinGet upgrade terminal is already launching.");
    }
    set({ launchingUpgrade: true });
    try {
      return await tauriApi.appLaunchWingetUpgrade();
    } finally {
      set({ launchingUpgrade: false });
    }
  },
}));
