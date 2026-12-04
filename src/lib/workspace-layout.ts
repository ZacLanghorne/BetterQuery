export type SidebarMode = "bigquery" | "favourites" | "files";

export interface WorkspaceLayoutState {
  sidebarOpen: boolean;
  sidebarMode: SidebarMode;
  sidebarWidth: number;
  editorRatio: number;
  editorSplitRatio: number;
}

export const WORKSPACE_LAYOUT_STORAGE_KEY = "betterquery.workspaceLayout.v1";

export const DEFAULT_WORKSPACE_LAYOUT: WorkspaceLayoutState = {
  sidebarOpen: true,
  sidebarMode: "bigquery",
  sidebarWidth: 290,
  editorRatio: 0.52,
  editorSplitRatio: 0.5,
};

function clampNumber(
  raw: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, raw));
}

function isSidebarMode(raw: unknown): raw is SidebarMode {
  return raw === "bigquery" || raw === "favourites" || raw === "files";
}

export function clampWorkspaceLayout(
  raw: Partial<WorkspaceLayoutState> | null | undefined
): WorkspaceLayoutState {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_WORKSPACE_LAYOUT };
  }
  return {
    sidebarOpen:
      typeof raw.sidebarOpen === "boolean"
        ? raw.sidebarOpen
        : DEFAULT_WORKSPACE_LAYOUT.sidebarOpen,
    sidebarMode: isSidebarMode(raw.sidebarMode)
      ? raw.sidebarMode
      : DEFAULT_WORKSPACE_LAYOUT.sidebarMode,
    sidebarWidth: clampNumber(
      raw.sidebarWidth,
      DEFAULT_WORKSPACE_LAYOUT.sidebarWidth,
      200,
      540
    ),
    editorRatio: clampNumber(
      raw.editorRatio,
      DEFAULT_WORKSPACE_LAYOUT.editorRatio,
      0.2,
      0.8
    ),
    editorSplitRatio: clampNumber(
      raw.editorSplitRatio,
      DEFAULT_WORKSPACE_LAYOUT.editorSplitRatio,
      0.25,
      0.75
    ),
  };
}

export function loadWorkspaceLayout(
  storage: Pick<Storage, "getItem"> | undefined = typeof window !== "undefined"
    ? window.localStorage
    : undefined
): WorkspaceLayoutState {
  if (!storage) {
    return { ...DEFAULT_WORKSPACE_LAYOUT };
  }
  try {
    const raw = storage.getItem(WORKSPACE_LAYOUT_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_WORKSPACE_LAYOUT };
    }
    const parsed = JSON.parse(raw) as Partial<WorkspaceLayoutState>;
    return clampWorkspaceLayout(parsed);
  } catch {
    return { ...DEFAULT_WORKSPACE_LAYOUT };
  }
}

export function saveWorkspaceLayout(
  layout: WorkspaceLayoutState,
  storage: Pick<Storage, "setItem"> | undefined = typeof window !== "undefined"
    ? window.localStorage
    : undefined
): void {
  if (!storage) return;
  try {
    storage.setItem(
      WORKSPACE_LAYOUT_STORAGE_KEY,
      JSON.stringify(clampWorkspaceLayout(layout))
    );
  } catch {
    // Ignore storage quota or security restrictions
  }
}
