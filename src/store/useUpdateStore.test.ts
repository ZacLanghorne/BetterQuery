import { beforeEach, describe, expect, it, vi } from "vitest";
import { tauriApi } from "../lib/tauri-api";
import { DEFAULT_APP_SETTINGS, useSettingsStore } from "./useSettingsStore";
import {
  isUpdateVisibleInHeader,
  shouldRunAutoUpdateCheck,
  UPDATE_CHECK_INTERVAL_MS,
  useUpdateStore,
} from "./useUpdateStore";

vi.mock("../lib/tauri-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/tauri-api")>();
  return {
    ...actual,
    tauriApi: {
      ...actual.tauriApi,
      appGetAboutInfo: vi.fn(),
      appCheckUpdate: vi.fn(),
      appLaunchWingetUpgrade: vi.fn(),
      updateSettings: vi.fn().mockImplementation(async (next) => next),
      setWindowTheme: vi.fn().mockResolvedValue(undefined),
    },
  };
});

describe("useUpdateStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsStore.setState({
      settings: { ...DEFAULT_APP_SETTINGS },
      effectiveTheme: "dark",
      loaded: true,
    });
    useUpdateStore.setState({
      aboutInfo: null,
      updateResult: null,
      checking: false,
      error: null,
      launchingUpgrade: false,
    });
  });

  it("throttles automatic update checks to 24h intervals", () => {
    const now = 1_700_000_000_000;
    expect(shouldRunAutoUpdateCheck(false, null, now)).toBe(false);
    expect(shouldRunAutoUpdateCheck(true, null, now)).toBe(true);
    expect(shouldRunAutoUpdateCheck(true, 0, now)).toBe(true);
    expect(
      shouldRunAutoUpdateCheck(true, now - UPDATE_CHECK_INTERVAL_MS + 1000, now)
    ).toBe(false);
    expect(
      shouldRunAutoUpdateCheck(true, now - UPDATE_CHECK_INTERVAL_MS, now)
    ).toBe(true);
  });

  it("hides header pill when update is skipped or unavailable", () => {
    const available = {
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      updateAvailable: true,
      releaseUrl: "https://github.com/ZacLanghorne/BetterQuery/releases",
      releaseName: "v1.1.0",
      publishedAt: null,
      releaseNotes: null,
    };
    expect(isUpdateVisibleInHeader(null, null)).toBe(false);
    expect(isUpdateVisibleInHeader(available, null)).toBe(true);
    expect(isUpdateVisibleInHeader(available, "1.1.0")).toBe(false);
    expect(isUpdateVisibleInHeader(available, "1.0.9")).toBe(true);
    expect(
      isUpdateVisibleInHeader({ ...available, updateAvailable: false }, null)
    ).toBe(false);
  });

  it("suppresses network errors on automatic check but surfaces them on manual check", async () => {
    vi.mocked(tauriApi.appCheckUpdate).mockRejectedValueOnce(
      new Error("Offline")
    );
    await useUpdateStore.getState().checkForUpdates({ manual: false });
    expect(useUpdateStore.getState().error).toBeNull();
    expect(useUpdateStore.getState().checking).toBe(false);

    vi.mocked(tauriApi.appCheckUpdate).mockRejectedValueOnce(
      new Error("GitHub Releases unreachable")
    );
    await useUpdateStore.getState().checkForUpdates({ manual: true });
    expect(useUpdateStore.getState().error).toBe(
      "GitHub Releases unreachable"
    );
    expect(useUpdateStore.getState().checking).toBe(false);
  });

  it("persists skipped version through useSettingsStore", async () => {
    await useUpdateStore.getState().skipVersion("1.2.3");
    expect(useSettingsStore.getState().settings.skippedUpdateVersion).toBe(
      "1.2.3"
    );
    expect(tauriApi.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ skippedUpdateVersion: "1.2.3" })
    );
  });
});
