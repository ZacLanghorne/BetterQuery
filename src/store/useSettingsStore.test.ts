import { beforeEach, describe, expect, it, vi } from "vitest";
import { tauriApi } from "../lib/tauri-api";
import {
  clampEditorFontSize,
  DEFAULT_APP_SETTINGS,
  EDITOR_FONT_SIZE_DEFAULT,
  EDITOR_FONT_SIZE_MAX,
  EDITOR_FONT_SIZE_MIN,
  resolveEffectiveTheme,
  useSettingsStore,
} from "./useSettingsStore";

vi.mock("../lib/tauri-api", () => ({
  tauriApi: {
    getSettings: vi.fn(),
    updateSettings: vi.fn(),
    setWindowTheme: vi.fn().mockResolvedValue(undefined),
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
    expect(tauriApi.setWindowTheme).toHaveBeenLastCalledWith("dark-modern");

    await useSettingsStore.getState().cycleTheme();
    expect(useSettingsStore.getState().settings.theme).toBe("light");
    expect(useSettingsStore.getState().effectiveTheme).toBe("light");
    expect(tauriApi.setWindowTheme).toHaveBeenLastCalledWith("light");

    await useSettingsStore.getState().cycleTheme();
    expect(useSettingsStore.getState().settings.theme).toBe("system");
    expect(useSettingsStore.getState().effectiveTheme).toBe("dark");
    expect(tauriApi.setWindowTheme).toHaveBeenLastCalledWith("dark");

    await useSettingsStore.getState().cycleTheme();
    expect(useSettingsStore.getState().settings.theme).toBe("dark");
    expect(useSettingsStore.getState().effectiveTheme).toBe("dark");
    expect(tauriApi.setWindowTheme).toHaveBeenLastCalledWith("dark");
  });

  it("clamps and rounds editor font sizes accurately", () => {
    expect(clampEditorFontSize(Number.NaN)).toBe(EDITOR_FONT_SIZE_DEFAULT);
    expect(clampEditorFontSize(6)).toBe(EDITOR_FONT_SIZE_MIN);
    expect(clampEditorFontSize(40)).toBe(EDITOR_FONT_SIZE_MAX);
    expect(clampEditorFontSize(14.3)).toBe(14.5);
    expect(clampEditorFontSize(14.7)).toBe(14.5);
    expect(clampEditorFontSize(15)).toBe(15);
  });

  it("adjusts, resets, and persists editor font size while ignoring stale responses", async () => {
    let resolveFirst!: (val: typeof DEFAULT_APP_SETTINGS) => void;
    let resolveSecond!: (val: typeof DEFAULT_APP_SETTINGS) => void;

    vi.mocked(tauriApi.updateSettings)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirst = resolve;
        })
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveSecond = resolve;
        })
      );

    const p1 = useSettingsStore.getState().adjustEditorFontSize(1);
    expect(useSettingsStore.getState().settings.editorFontSize).toBe(14.5);

    const p2 = useSettingsStore.getState().adjustEditorFontSize(1);
    expect(useSettingsStore.getState().settings.editorFontSize).toBe(15.5);

    // Resolve first (stale) request after second — must not overwrite 15.5
    resolveSecond({ ...DEFAULT_APP_SETTINGS, editorFontSize: 15.5 });
    await expect(p2).resolves.toBe(15.5);
    resolveFirst({ ...DEFAULT_APP_SETTINGS, editorFontSize: 14.5 });
    await expect(p1).resolves.toBe(14.5);
    expect(useSettingsStore.getState().settings.editorFontSize).toBe(15.5);

    vi.mocked(tauriApi.updateSettings).mockImplementation(async (next) => next);
    await expect(useSettingsStore.getState().resetEditorFontSize()).resolves.toBe(
      EDITOR_FONT_SIZE_DEFAULT
    );
    expect(useSettingsStore.getState().settings.editorFontSize).toBe(
      EDITOR_FONT_SIZE_DEFAULT
    );
  });
});
