import { beforeEach, describe, expect, it, vi } from "vitest";
import { tauriApi } from "../lib/tauri-api";
import {
  DEFAULT_APP_SETTINGS,
  resolveEffectiveTheme,
  useSettingsStore,
} from "./useSettingsStore";

vi.mock("../lib/tauri-api", () => ({
  tauriApi: {
    getSettings: vi.fn(),
    updateSettings: vi.fn(),
  },
}));

describe("useSettingsStore theme handling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsStore.setState({
      settings: { ...DEFAULT_APP_SETTINGS },
      effectiveTheme: "dark",
      loaded: false,
    });
    vi.mocked(tauriApi.updateSettings).mockImplementation(
      async (next) => next
    );
  });

  it("resolves effective themes accurately", () => {
    expect(resolveEffectiveTheme("dark")).toBe("dark");
    expect(resolveEffectiveTheme("dark-modern")).toBe("dark-modern");
    expect(resolveEffectiveTheme("light")).toBe("light");
    expect(resolveEffectiveTheme("system")).toBe("dark");
    expect(resolveEffectiveTheme("unknown")).toBe("dark");
  });

  it("cycles through dark, dark-modern, light, and system", async () => {
    await useSettingsStore.getState().cycleTheme();
    expect(useSettingsStore.getState().settings.theme).toBe("dark-modern");
    expect(useSettingsStore.getState().effectiveTheme).toBe("dark-modern");

    await useSettingsStore.getState().cycleTheme();
    expect(useSettingsStore.getState().settings.theme).toBe("light");
    expect(useSettingsStore.getState().effectiveTheme).toBe("light");

    await useSettingsStore.getState().cycleTheme();
    expect(useSettingsStore.getState().settings.theme).toBe("system");
    expect(useSettingsStore.getState().effectiveTheme).toBe("dark");

    await useSettingsStore.getState().cycleTheme();
    expect(useSettingsStore.getState().settings.theme).toBe("dark");
    expect(useSettingsStore.getState().effectiveTheme).toBe("dark");
  });
});
