import { describe, expect, it } from "vitest";
import {
  DEFAULT_WORKSPACE_LAYOUT,
  loadWorkspaceLayout,
  saveWorkspaceLayout,
  WORKSPACE_LAYOUT_STORAGE_KEY,
} from "./workspace-layout";

function createMemoryStorage(initial?: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe("workspace-layout", () => {
  it("returns defaults when storage is empty or malformed", () => {
    expect(loadWorkspaceLayout(createMemoryStorage())).toEqual(
      DEFAULT_WORKSPACE_LAYOUT
    );
    expect(
      loadWorkspaceLayout(
        createMemoryStorage({ [WORKSPACE_LAYOUT_STORAGE_KEY]: "{bad json" })
      )
    ).toEqual(DEFAULT_WORKSPACE_LAYOUT);
  });

  it("saves and restores valid layout values", () => {
    const storage = createMemoryStorage();
    const custom = {
      sidebarOpen: false,
      sidebarMode: "files" as const,
      sidebarWidth: 340,
      editorRatio: 0.64,
      editorSplitRatio: 0.4,
    };
    saveWorkspaceLayout(custom, storage);
    expect(loadWorkspaceLayout(storage)).toEqual(custom);
  });

  it("clamps out-of-range dimensions and ignores invalid sidebar modes", () => {
    const storage = createMemoryStorage({
      [WORKSPACE_LAYOUT_STORAGE_KEY]: JSON.stringify({
        sidebarOpen: "yes",
        sidebarMode: "unknown-pane",
        sidebarWidth: 9999,
        editorRatio: -2,
        editorSplitRatio: 0.99,
      }),
    });
    expect(loadWorkspaceLayout(storage)).toEqual({
      sidebarOpen: DEFAULT_WORKSPACE_LAYOUT.sidebarOpen,
      sidebarMode: DEFAULT_WORKSPACE_LAYOUT.sidebarMode,
      sidebarWidth: 540,
      editorRatio: 0.2,
      editorSplitRatio: 0.75,
    });
  });
});
