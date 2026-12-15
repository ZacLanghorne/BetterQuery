import { save } from "@tauri-apps/plugin-dialog";
import { create } from "zustand";
import { formatBigQuerySql } from "../lib/bq-sql-formatter";
import { getStatementAtOffset } from "../lib/bq-statement-splitter";
import {
  fileBasename,
  isPathInsideDir,
  joinWindowsPath,
  parentDirPath,
  pathsEqual,
} from "../lib/path-utils";
import { normalizeIpcError, tauriApi } from "../lib/tauri-api";
import {
  createInitialSplitState,
  getTabPane,
  normalizeSplitState,
  reconcileCloseSplit,
  reconcileFocusPane,
  reconcileNewTab,
  reconcileSelectTab,
  reconcileSplitToPane,
  type EditorPane,
  type ReconciledSplitResult,
  type SplitTabState,
} from "../lib/split-tabs";
import type {
  DryRunResponse,
  QueryExecutionResult,
  QueryParameterInput,
  WorkspaceTab,
} from "../types/ipc";
import {
  formatterOptionsFromSettings,
  useSettingsStore,
} from "./useSettingsStore";

export type DryRunStatus = "idle" | "validating" | "valid" | "error";

export interface TabRuntimeState {
  id: string;
  profileId: string | null;
  title: string;
  sql: string;
  savedSql: string;
  filePath: string | null;
  fileModifiedAt: number | null;
  sortOrder: number;
  location: string;
  maxBytesBilled: number | null;
  rowLimit: number | null;
  // Ephemeral runtime-only session & execution state (never persisted across restarts)
  useQueryCache: boolean;
  queryParameters: QueryParameterInput[];
  selectionSql: string;
  cursorOffset: number;
  sessionEnabled: boolean;
  sessionId: string | null;
  sessionLocked: boolean;
  sessionAborting: boolean;
  sessionExpired: boolean;
  running: boolean;
  cancelling: boolean;
  runError: string | null;
  result: QueryExecutionResult | null;
  dryRunStatus: DryRunStatus;
  dryRun: DryRunResponse | null;
  dryRunError: string | null;
  dryRunSeq: number;
}

export function isTabDirty(tab: TabRuntimeState): boolean {
  if (!tab.filePath) return false;
  return tab.sql !== tab.savedSql;
}

export function resolveEffectiveMaxBytesBilled(
  tabOverride: number | null,
  globalDefault: number | null
): number | null {
  if (tabOverride !== null && tabOverride < 0) return null;
  if (tabOverride !== null && tabOverride > 0) return tabOverride;
  if (globalDefault !== null && globalDefault > 0) return globalDefault;
  return null;
}

export interface GuardConfirmationState {
  tabId: string;
  mode: "current" | "all";
  estimatedBytes: number;
  estimatedCostUsd: number;
  limitBytes: number;
  sqlOverride?: string;
}

export interface ResultTabEntry {
  id: string;
  number: number;
  label: string;
  sourceTabId: string;
  sql: string;
  result: QueryExecutionResult;
  createdAt: number;
}

export interface SharedSessionSlice {
  sessionEnabled: boolean;
  sessionId: string | null;
  sessionLocation: string | null;
  sessionLocked: boolean;
  sessionAborting: boolean;
  sessionExpired: boolean;
}

const EMPTY_SHARED_SESSION: SharedSessionSlice = {
  sessionEnabled: false,
  sessionId: null,
  sessionLocation: null,
  sessionLocked: false,
  sessionAborting: false,
  sessionExpired: false,
};

function getSharedSessionSlice(state: WorkspaceState): SharedSessionSlice {
  return {
    sessionEnabled: state.sessionEnabled,
    sessionId: state.sessionId,
    sessionLocation: state.sessionLocation,
    sessionLocked: state.sessionLocked,
    sessionAborting: state.sessionAborting,
    sessionExpired: state.sessionExpired,
  };
}

function applySharedSessionToTab(
  tab: TabRuntimeState,
  shared: SharedSessionSlice
): TabRuntimeState {
  return {
    ...tab,
    sessionEnabled: shared.sessionEnabled,
    sessionId: shared.sessionId,
    sessionLocked: shared.sessionLocked,
    sessionAborting: shared.sessionAborting,
    sessionExpired: shared.sessionExpired,
    location:
      shared.sessionLocked && shared.sessionLocation
        ? shared.sessionLocation
        : tab.location,
  };
}

interface WorkspaceState {
  tabs: TabRuntimeState[];
  activeTabId: string;
  splitEnabled: boolean;
  activePane: EditorPane;
  leftTabId: string;
  rightTabId: string | null;
  paneByTabId: Record<string, EditorPane>;
  initialized: boolean;
  // Shared workspace session state persists across tabs in memory, not across restarts
  sessionEnabled: boolean;
  sessionId: string | null;
  sessionLocation: string | null;
  sessionLocked: boolean;
  sessionAborting: boolean;
  sessionExpired: boolean;
  sessionTempTables: string[];
  preferredSessionMode: boolean;
  preferredLocation: string;
  pendingGuardConfirmation: GuardConfirmationState | null;
  pendingCloseDirtyTabId: string | null;
  pendingAppClose: boolean;
  resultTabs: ResultTabEntry[];
  activeResultTabId: string | null;
  resultsPanelView: "results" | "history";
  nextResultNumber: number;

  initTabs: (profileId: string | null, defaultLocation: string) => Promise<void>;
  createTab: (
    initialSql?: string,
    title?: string,
    targetPane?: EditorPane
  ) => Promise<string>;
  openFileInTab: (filePath: string, targetPane?: EditorPane) => Promise<string>;
  saveTab: (tabId: string, defaultDir?: string | null) => Promise<string | null>;
  saveTabAs: (tabId: string, defaultDir?: string | null) => Promise<string | null>;
  reloadTabFromDisk: (tabId: string) => Promise<void>;
  syncRenamedPath: (oldPath: string, newPath: string, isDir: boolean) => void;
  unlinkDeletedPath: (deletedPath: string, isDir: boolean) => void;
  requestCloseTab: (tabId: string) => Promise<void>;
  confirmCloseDirtyTab: (action: "save" | "discard" | "cancel") => Promise<void>;
  requestAppClose: () => boolean;
  confirmAppClose: (
    action: "save_all" | "discard_all" | "cancel"
  ) => Promise<boolean>;
  duplicateTab: (tabId: string) => Promise<string | null>;
  closeOtherTabs: (tabId: string) => Promise<void>;
  closeTabsToRight: (tabId: string) => Promise<void>;
  closeTab: (tabId: string) => Promise<void>;
  selectTab: (tabId: string) => void;
  focusPane: (pane: EditorPane) => void;
  toggleSplit: (tabId?: string) => Promise<void>;
  splitTabToPane: (tabId: string, targetPane: EditorPane) => void;
  closeSplit: (keepPane?: EditorPane) => void;
  renameTab: (tabId: string, title: string) => void;
  setTabSql: (tabId: string, sql: string) => void;
  setTabSelection: (tabId: string, selectionSql: string) => void;
  setTabCursorOffset: (tabId: string, cursorOffset: number) => void;
  setTabLocation: (tabId: string, location: string) => void;
  setTabMaxBytesBilled: (tabId: string, maxBytesBilled: number | null) => void;
  setTabRowLimit: (tabId: string, rowLimit: number | null) => void;
  setTabUseQueryCache: (tabId: string, useQueryCache: boolean) => void;
  setTabQueryParameters: (
    tabId: string,
    queryParameters: QueryParameterInput[]
  ) => void;
  toggleTabSessionMode: (tabId: string) => void;
  adoptActiveSession: (
    sessionId: string,
    location: string,
    uploadedTempTable?: string
  ) => void;
  endTabSession: (tabId: string) => Promise<void>;
  resetExpiredSession: (tabId: string) => void;
  triggerDryRun: (tabId: string, sqlOverride?: string) => Promise<void>;
  executeQuery: (
    tabId: string,
    mode?: "current" | "all",
    options?: {
      bypassGuardCheck?: boolean;
      overrideMaxBytesBilled?: number | null;
      overrideRowLimit?: number | null;
      sqlOverride?: string;
    }
  ) => Promise<QueryExecutionResult | null>;
  dismissGuardConfirmation: () => void;
  confirmGuardExecution: (bypassLimitOnce: boolean) => Promise<void>;
  cancelQuery: (tabId: string) => Promise<void>;
  setTabPreviewResult: (
    tabId: string,
    result: QueryExecutionResult,
    sql?: string
  ) => void;
  setTabRunError: (tabId: string, message: string | null) => void;
  selectResultTab: (resultTabId: string) => void;
  renameResultTab: (resultTabId: string, label: string) => void;
  closeResultTab: (resultTabId: string) => void;
  closeOtherResultTabs: (resultTabId: string) => void;
  closeAllResultTabs: () => void;
  setResultsPanelView: (view: "results" | "history") => void;
}

const saveTimers = new Map<string, number>();

function appendResultTabsState(
  prev: WorkspaceState,
  sourceTabId: string,
  fallbackSql: string,
  results: QueryExecutionResult[]
): Pick<
  WorkspaceState,
  "resultTabs" | "activeResultTabId" | "resultsPanelView" | "nextResultNumber"
> {
  if (results.length === 0) {
    return {
      resultTabs: prev.resultTabs,
      activeResultTabId: prev.activeResultTabId,
      resultsPanelView: "results",
      nextResultNumber: prev.nextResultNumber,
    };
  }
  const configuredMax = useSettingsStore.getState().settings.maxResultTabs;
  const maxTabs = Math.max(5, Math.min(50, configuredMax || 20));
  let num = prev.nextResultNumber;
  const now = Date.now();
  const newEntries: ResultTabEntry[] = results.map((result, idx) => {
    const sql = result.querySql?.trim() ? result.querySql : fallbackSql;
    const entry: ResultTabEntry = {
      id: result.resultId,
      number: num,
      label: `Result ${num}`,
      sourceTabId,
      sql,
      result,
      createdAt: now + idx,
    };
    num += 1;
    return entry;
  });

  const nextTabs = [...prev.resultTabs, ...newEntries];
  while (nextTabs.length > maxTabs) {
    const dropped = nextTabs.shift();
    if (dropped) {
      void tauriApi.resultsEvict(dropped.result.resultId).catch(() => {});
    }
  }
  return {
    resultTabs: nextTabs,
    activeResultTabId: newEntries[0].id,
    resultsPanelView: "results",
    nextResultNumber: num,
  };
}

function isSqlFilePath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith(".sql") || lower.endsWith(".bqsql");
}

async function writeAndSyncTabFile(
  tabId: string,
  targetPath: string,
  rawSql: string,
  getState: () => WorkspaceState,
  setState: (
    partial:
      | Partial<WorkspaceState>
      | ((prev: WorkspaceState) => Partial<WorkspaceState>)
  ) => void
): Promise<string> {
  const settings = useSettingsStore.getState().settings;
  let contentToWrite = rawSql;
  if (settings.formatOnSave && isSqlFilePath(targetPath)) {
    const formatted = formatBigQuerySql(
      rawSql,
      formatterOptionsFromSettings(settings)
    );
    if (formatted) {
      contentToWrite = rawSql.endsWith("\n") ? `${formatted}\n` : formatted;
    }
  }

  const res = await tauriApi.fsWriteFile(targetPath, contentToWrite);
  setState((prev) => ({
    tabs: prev.tabs.map((t) =>
      t.id === tabId
        ? {
            ...t,
            title: res.name,
            sql: contentToWrite,
            filePath: res.path,
            savedSql: contentToWrite,
            fileModifiedAt: res.modifiedAt,
          }
        : t
    ),
  }));
  const updated = getState().tabs.find((t) => t.id === tabId);
  if (updated) {
    void tauriApi
      .tabSave(toPersistedTab(updated, getState().activeTabId === tabId))
      .catch(() => {});
  }
  return res.path;
}

async function closeTabSequence(
  targetIds: string[],
  getState: () => WorkspaceState
): Promise<void> {
  for (const id of targetIds) {
    const current = getState().tabs.find((t) => t.id === id);
    if (!current) continue;
    if (isTabDirty(current)) {
      await getState().requestCloseTab(id);
      return;
    }
    await getState().closeTab(id);
  }
}

function makeTabId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `tab_${crypto.randomUUID()}`;
  }
  return `tab_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function toRuntimeTab(
  persisted: WorkspaceTab,
  shared: Partial<SharedSessionSlice> = EMPTY_SHARED_SESSION
): TabRuntimeState {
  const sessionLocked = Boolean(shared.sessionLocked && shared.sessionId);
  const location =
    sessionLocked && shared.sessionLocation
      ? shared.sessionLocation
      : persisted.location || "US";
  return {
    id: persisted.id,
    profileId: persisted.profileId,
    title: persisted.title,
    sql: persisted.sqlContent,
    savedSql: persisted.sqlContent,
    filePath: persisted.filePath ?? null,
    fileModifiedAt: null,
    sortOrder: persisted.sortOrder,
    location,
    maxBytesBilled: persisted.maxBytesBilled,
    rowLimit: persisted.rowLimit ?? null,
    useQueryCache: true,
    queryParameters: [],
    selectionSql: "",
    cursorOffset: 0,
    sessionEnabled: Boolean(shared.sessionEnabled),
    sessionId: shared.sessionId ?? null,
    sessionLocked,
    sessionAborting: Boolean(shared.sessionAborting),
    sessionExpired: Boolean(shared.sessionExpired),
    running: false,
    cancelling: false,
    runError: null,
    result: null,
    dryRunStatus: "idle",
    dryRun: null,
    dryRunError: null,
    dryRunSeq: 0,
  };
}

function toPersistedTab(tab: TabRuntimeState, isActive: boolean): WorkspaceTab {
  return {
    id: tab.id,
    profileId: tab.profileId,
    title: tab.title,
    sqlContent: tab.sql,
    sortOrder: tab.sortOrder,
    location: tab.location,
    maxBytesBilled: tab.maxBytesBilled,
    rowLimit: tab.rowLimit,
    filePath: tab.filePath,
    isActive,
    updatedAt: Math.floor(Date.now() / 1000),
  };
}

function schedulePersistTab(tab: TabRuntimeState, isActive: boolean): void {
  const existing = saveTimers.get(tab.id);
  if (existing !== undefined && typeof window !== "undefined") {
    window.clearTimeout(existing);
  }
  const persist = () => {
    void tauriApi.tabSave(toPersistedTab(tab, isActive)).catch(() => {});
  };
  if (typeof window !== "undefined") {
    const id = window.setTimeout(persist, 350);
    saveTimers.set(tab.id, id);
  } else {
    persist();
  }
}

function isSessionExpiredMessage(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    lower.includes("session") &&
    (lower.includes("expired") ||
      lower.includes("not found") ||
      lower.includes("aborted") ||
      lower.includes("terminated"))
  );
}

function getSplitSlice(state: WorkspaceState): SplitTabState {
  return {
    splitEnabled: state.splitEnabled,
    activePane: state.activePane,
    leftTabId: state.leftTabId,
    rightTabId: state.rightTabId,
    paneByTabId: state.paneByTabId,
  };
}

function splitPatch(reconciled: ReconciledSplitResult) {
  return {
    activeTabId: reconciled.activeTabId,
    splitEnabled: reconciled.split.splitEnabled,
    activePane: reconciled.split.activePane,
    leftTabId: reconciled.split.leftTabId,
    rightTabId: reconciled.split.rightTabId,
    paneByTabId: reconciled.split.paneByTabId,
  };
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  tabs: [],
  activeTabId: "",
  splitEnabled: false,
  activePane: "left",
  leftTabId: "",
  rightTabId: null,
  paneByTabId: {},
  initialized: false,
  ...EMPTY_SHARED_SESSION,
  sessionTempTables: [],
  preferredSessionMode: false,
  preferredLocation: "US",
  pendingGuardConfirmation: null,
  pendingCloseDirtyTabId: null,
  pendingAppClose: false,
  resultTabs: [],
  activeResultTabId: null,
  resultsPanelView: "results",
  nextResultNumber: 1,

  initTabs: async (profileId, defaultLocation) => {
    const loc = defaultLocation || "US";
    try {
      const loaded = await tauriApi.tabsLoad();
      if (loaded.length > 0) {
        // Sessions never persist across restarts
        const runtime = await Promise.all(
          loaded.map(async (t) => {
            const rt = toRuntimeTab(t, EMPTY_SHARED_SESSION);
            if (rt.filePath) {
              try {
                const disk = await tauriApi.fsReadFile(rt.filePath);
                rt.sql = disk.content;
                rt.savedSql = disk.content;
                rt.fileModifiedAt = disk.modifiedAt;
                rt.title = disk.name;
              } catch {
                // Keep cached SQL if file was moved or drive disconnected
              }
            }
            return rt;
          })
        );
        const active = loaded.find((t) => t.isActive) ?? loaded[0];
        const reconciled = normalizeSplitState(
          runtime.map((t) => t.id),
          active.id,
          createInitialSplitState(active.id)
        );
        set({
          tabs: runtime,
          ...splitPatch(reconciled),
          initialized: true,
          ...EMPTY_SHARED_SESSION,
          preferredSessionMode: false,
          preferredLocation: loc,
        });
        return;
      }
    } catch {
      // Fall back to creating initial tab
    }

    const firstId = makeTabId();
    const initialPersisted: WorkspaceTab = {
      id: firstId,
      profileId,
      title: "Query 1",
      sqlContent: "",
      sortOrder: 0,
      location: loc,
      maxBytesBilled: null,
      rowLimit: null,
      filePath: null,
      isActive: true,
      updatedAt: Math.floor(Date.now() / 1000),
    };
    const initialRuntime = toRuntimeTab(initialPersisted, EMPTY_SHARED_SESSION);
    const initialSplit = createInitialSplitState(firstId);
    set({
      tabs: [initialRuntime],
      activeTabId: firstId,
      splitEnabled: initialSplit.splitEnabled,
      activePane: initialSplit.activePane,
      leftTabId: initialSplit.leftTabId,
      rightTabId: initialSplit.rightTabId,
      paneByTabId: initialSplit.paneByTabId,
      initialized: true,
      ...EMPTY_SHARED_SESSION,
      preferredSessionMode: false,
      preferredLocation: loc,
    });
    void tauriApi.tabSave(initialPersisted).catch(() => {});
  },

  createTab: async (initialSql = "", title, targetPane) => {
    const state = get();
    const nextOrder =
      state.tabs.length > 0
        ? Math.max(...state.tabs.map((t) => t.sortOrder)) + 1
        : 0;
    const nextNumber = state.tabs.length + 1;
    const id = makeTabId();
    const profileId = state.tabs[0]?.profileId ?? null;
    const location =
      state.sessionLocked && state.sessionLocation
        ? state.sessionLocation
        : state.preferredLocation || "US";
    const tabTitle = title ?? `Query ${nextNumber}`;

    const persisted: WorkspaceTab = {
      id,
      profileId,
      title: tabTitle,
      sqlContent: initialSql,
      sortOrder: nextOrder,
      location,
      maxBytesBilled: null,
      rowLimit: null,
      filePath: null,
      isActive: true,
      updatedAt: Math.floor(Date.now() / 1000),
    };

    const runtime = toRuntimeTab(persisted, getSharedSessionSlice(state));
    set((prev) => {
      const nextTabs = [...prev.tabs, runtime];
      const reconciled = reconcileNewTab(
        nextTabs.map((t) => t.id),
        id,
        getSplitSlice(prev),
        targetPane
      );
      return {
        tabs: nextTabs,
        ...splitPatch(reconciled),
      };
    });
    void tauriApi.tabSave(persisted).catch(() => {});
    void tauriApi.tabsSetActive(id).catch(() => {});
    return id;
  },

  openFileInTab: async (filePath, targetPane) => {
    const existing = get().tabs.find((t) => pathsEqual(t.filePath, filePath));
    if (existing) {
      get().selectTab(existing.id);
      return existing.id;
    }

    const fileData = await tauriApi.fsReadFile(filePath);
    const state = get();
    const nextOrder =
      state.tabs.length > 0
        ? Math.max(...state.tabs.map((t) => t.sortOrder)) + 1
        : 0;
    const id = makeTabId();
    const profileId = state.tabs[0]?.profileId ?? null;
    const location =
      state.sessionLocked && state.sessionLocation
        ? state.sessionLocation
        : state.preferredLocation || "US";

    const persisted: WorkspaceTab = {
      id,
      profileId,
      title: fileData.name,
      sqlContent: fileData.content,
      sortOrder: nextOrder,
      location,
      maxBytesBilled: null,
      rowLimit: null,
      filePath: fileData.path,
      isActive: true,
      updatedAt: Math.floor(Date.now() / 1000),
    };

    const runtime: TabRuntimeState = {
      ...toRuntimeTab(persisted, getSharedSessionSlice(state)),
      savedSql: fileData.content,
      fileModifiedAt: fileData.modifiedAt,
    };

    set((prev) => {
      const nextTabs = [...prev.tabs, runtime];
      const reconciled = reconcileNewTab(
        nextTabs.map((t) => t.id),
        id,
        getSplitSlice(prev),
        targetPane
      );
      return {
        tabs: nextTabs,
        ...splitPatch(reconciled),
      };
    });
    void tauriApi.tabSave(persisted).catch(() => {});
    void tauriApi.tabsSetActive(id).catch(() => {});
    return id;
  },

  saveTab: async (tabId, defaultDir = null) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab) return null;
    if (!tab.filePath) {
      return get().saveTabAs(tabId, defaultDir);
    }
    return writeAndSyncTabFile(tabId, tab.filePath, tab.sql, get, set);
  },

  saveTabAs: async (tabId, defaultDir = null) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab) return null;

    const suggestedName = tab.title.toLowerCase().endsWith(".sql")
      ? tab.title
      : `${tab.title.replace(/[^a-zA-Z0-9_-]+/g, "_").toLowerCase() || "query"}.sql`;
    const baseDir = tab.filePath ? parentDirPath(tab.filePath) : defaultDir;
    const defaultPath = baseDir
      ? joinWindowsPath(baseDir, suggestedName)
      : suggestedName;

    const chosenPath = await save({
      title: "Save SQL Script",
      defaultPath,
      filters: [
        { name: "SQL Script", extensions: ["sql", "bqsql"] },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (!chosenPath) return null;

    return writeAndSyncTabFile(tabId, chosenPath, tab.sql, get, set);
  },

  reloadTabFromDisk: async (tabId) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab || !tab.filePath) return;
    const disk = await tauriApi.fsReadFile(tab.filePath);
    set((prev) => ({
      tabs: prev.tabs.map((t) =>
        t.id === tabId
          ? {
              ...t,
              title: disk.name,
              sql: disk.content,
              savedSql: disk.content,
              fileModifiedAt: disk.modifiedAt,
            }
          : t
      ),
    }));
    const updated = get().tabs.find((t) => t.id === tabId);
    if (updated) {
      void tauriApi.tabSave(toPersistedTab(updated, get().activeTabId === tabId)).catch(() => {});
    }
  },

  syncRenamedPath: (oldPath, newPath, isDir) => {
    set((prev) => ({
      tabs: prev.tabs.map((t) => {
        if (!t.filePath) return t;
        if (!isDir && pathsEqual(t.filePath, oldPath)) {
          return {
            ...t,
            filePath: newPath,
            title: fileBasename(newPath),
          };
        }
        if (isDir && isPathInsideDir(t.filePath, oldPath)) {
          const oldNormLen = oldPath.replace(/\//g, "\\").replace(/\\+$/, "").length;
          const suffix = t.filePath.replace(/\//g, "\\").slice(oldNormLen);
          const nextFilePath = `${newPath.replace(/\//g, "\\").replace(/\\+$/, "")}${suffix}`;
          return {
            ...t,
            filePath: nextFilePath,
            title: fileBasename(nextFilePath),
          };
        }
        return t;
      }),
    }));
    for (const t of get().tabs) {
      if (t.filePath && isPathInsideDir(t.filePath, newPath)) {
        void tauriApi.tabSave(toPersistedTab(t, get().activeTabId === t.id)).catch(() => {});
      }
    }
  },

  unlinkDeletedPath: (deletedPath, isDir) => {
    set((prev) => ({
      tabs: prev.tabs.map((t) => {
        if (!t.filePath) return t;
        const affected = isDir
          ? isPathInsideDir(t.filePath, deletedPath)
          : pathsEqual(t.filePath, deletedPath);
        if (!affected) return t;
        return {
          ...t,
          filePath: null,
          fileModifiedAt: null,
        };
      }),
    }));
  },

  requestCloseTab: async (tabId) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab) return;
    const confirmClose =
      useSettingsStore.getState().settings.confirmCloseDirtyTab;
    if (confirmClose && isTabDirty(tab)) {
      set({ pendingCloseDirtyTabId: tabId });
      return;
    }
    await get().closeTab(tabId);
  },

  confirmCloseDirtyTab: async (action) => {
    const tabId = get().pendingCloseDirtyTabId;
    if (!tabId) return;
    set({ pendingCloseDirtyTabId: null });
    if (action === "cancel") return;
    if (action === "save") {
      const saved = await get().saveTab(tabId);
      if (!saved) return;
    }
    await get().closeTab(tabId);
  },

  requestAppClose: () => {
    const confirmClose =
      useSettingsStore.getState().settings.confirmCloseDirtyTab;
    if (!confirmClose) return false;
    const hasDirty = get().tabs.some(isTabDirty);
    if (!hasDirty) return false;
    set({ pendingAppClose: true });
    return true;
  },

  confirmAppClose: async (action) => {
    if (action === "cancel") {
      set({ pendingAppClose: false });
      return false;
    }
    if (action === "save_all") {
      const dirtyTabs = get().tabs.filter(isTabDirty);
      for (const tab of dirtyTabs) {
        const saved = await get().saveTab(tab.id);
        if (!saved) {
          return false;
        }
      }
    }
    set({ pendingAppClose: false });
    return true;
  },

  duplicateTab: async (tabId) => {
    const state = get();
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!tab) return null;
    const pane = getTabPane(getSplitSlice(state), tabId);
    return get().createTab(tab.sql, `${tab.title} (Copy)`, pane);
  },

  closeOtherTabs: async (tabId) => {
    const state = get();
    const split = getSplitSlice(state);
    const pane = getTabPane(split, tabId);
    const targets = state.tabs
      .filter((t) => getTabPane(split, t.id) === pane && t.id !== tabId)
      .map((t) => t.id);
    await closeTabSequence(targets, get);
  },

  closeTabsToRight: async (tabId) => {
    const state = get();
    const split = getSplitSlice(state);
    const pane = getTabPane(split, tabId);
    const paneTabs = state.tabs.filter((t) => getTabPane(split, t.id) === pane);
    const idx = paneTabs.findIndex((t) => t.id === tabId);
    if (idx < 0) return;
    const targets = paneTabs.slice(idx + 1).map((t) => t.id);
    await closeTabSequence(targets, get);
  },

  closeTab: async (tabId) => {
    const state = get();
    const target = state.tabs.find((t) => t.id === tabId);
    if (!target) return;

    if (target.running) {
      void tauriApi.cancelQuery(tabId).catch(() => {});
    }

    const remaining = state.tabs.filter((t) => t.id !== tabId);
    if (remaining.length === 0) {
      await tauriApi.tabDelete(tabId).catch(() => {});
      await get().createTab("");
      return;
    }

    const split = getSplitSlice(state);
    const closedPane = getTabPane(split, tabId);
    const paneTabsBefore = state.tabs.filter(
      (t) => getTabPane(split, t.id) === closedPane
    );
    const remainingInClosedPane = remaining.filter(
      (t) => getTabPane(split, t.id) === closedPane
    );

    const closedPaneFallback =
      remainingInClosedPane.length > 0
        ? remainingInClosedPane[
            Math.min(
              Math.max(
                0,
                paneTabsBefore.findIndex((t) => t.id === tabId)
              ),
              remainingInClosedPane.length - 1
            )
          ].id
        : null;

    let nextActiveId = state.activeTabId;
    if (state.activeTabId === tabId) {
      if (closedPaneFallback) {
        nextActiveId = closedPaneFallback;
      } else {
        const otherPaneTab =
          closedPane === "right" ? state.leftTabId : state.rightTabId;
        nextActiveId =
          otherPaneTab && remaining.some((t) => t.id === otherPaneTab)
            ? otherPaneTab
            : remaining[0].id;
      }
    }

    const nextSplit = {
      ...split,
      leftTabId:
        closedPane === "left" && state.leftTabId === tabId
          ? (closedPaneFallback ?? state.leftTabId)
          : state.leftTabId,
      rightTabId:
        closedPane === "right" && state.rightTabId === tabId
          ? closedPaneFallback
          : state.rightTabId,
    };

    const reconciled = normalizeSplitState(
      remaining.map((t) => t.id),
      nextActiveId,
      nextSplit
    );

    set({ tabs: remaining, ...splitPatch(reconciled) });
    void tauriApi.tabDelete(tabId).catch(() => {});
    if (reconciled.activeTabId) {
      void tauriApi.tabsSetActive(reconciled.activeTabId).catch(() => {});
    }
  },

  selectTab: (tabId) => {
    const state = get();
    const target = state.tabs.find((t) => t.id === tabId);
    if (!target) return;
    const reconciled = reconcileSelectTab(
      state.tabs.map((t) => t.id),
      tabId,
      getSplitSlice(state)
    );
    set({
      ...splitPatch(reconciled),
      preferredLocation:
        state.sessionLocked && state.sessionLocation
          ? state.sessionLocation
          : target.location,
    });
    void tauriApi.tabsSetActive(tabId).catch(() => {});
  },

  focusPane: (pane) => {
    const state = get();
    const reconciled = reconcileFocusPane(
      state.tabs.map((t) => t.id),
      pane,
      getSplitSlice(state)
    );
    const target = state.tabs.find((t) => t.id === reconciled.activeTabId);
    set({
      ...splitPatch(reconciled),
      ...(target
        ? {
            preferredLocation:
              state.sessionLocked && state.sessionLocation
                ? state.sessionLocation
                : target.location,
          }
        : {}),
    });
    if (reconciled.activeTabId) {
      void tauriApi.tabsSetActive(reconciled.activeTabId).catch(() => {});
    }
  },

  toggleSplit: async (tabId) => {
    const state = get();
    if (state.splitEnabled) {
      get().closeSplit(state.activePane);
      return;
    }
    if (state.tabs.length <= 1) {
      await get().createTab("", undefined, "right");
      return;
    }
    const targetId = tabId ?? state.activeTabId;
    if (!targetId) return;
    get().splitTabToPane(targetId, "right");
  },

  splitTabToPane: (tabId, targetPane) => {
    const state = get();
    const target = state.tabs.find((t) => t.id === tabId);
    if (!target) return;
    const reconciled = reconcileSplitToPane(
      state.tabs.map((t) => t.id),
      tabId,
      targetPane,
      getSplitSlice(state)
    );
    set({
      ...splitPatch(reconciled),
      preferredLocation:
        state.sessionLocked && state.sessionLocation
          ? state.sessionLocation
          : target.location,
    });
    if (reconciled.activeTabId) {
      void tauriApi.tabsSetActive(reconciled.activeTabId).catch(() => {});
    }
  },

  closeSplit: (keepPane) => {
    const state = get();
    if (!state.splitEnabled) return;
    const reconciled = reconcileCloseSplit(
      state.tabs.map((t) => t.id),
      getSplitSlice(state),
      keepPane
    );
    const target = state.tabs.find((t) => t.id === reconciled.activeTabId);
    set({
      ...splitPatch(reconciled),
      ...(target
        ? {
            preferredLocation:
              state.sessionLocked && state.sessionLocation
                ? state.sessionLocation
                : target.location,
          }
        : {}),
    });
    if (reconciled.activeTabId) {
      void tauriApi.tabsSetActive(reconciled.activeTabId).catch(() => {});
    }
  },

  renameTab: (tabId, title) => {
    const clean = title.trim();
    if (!clean) return;
    set((prev) => ({
      tabs: prev.tabs.map((t) => (t.id === tabId ? { ...t, title: clean } : t)),
    }));
    const updated = get().tabs.find((t) => t.id === tabId);
    if (updated) {
      schedulePersistTab(updated, get().activeTabId === tabId);
    }
  },

  setTabSql: (tabId, sql) => {
    set((prev) => ({
      tabs: prev.tabs.map((t) => (t.id === tabId ? { ...t, sql } : t)),
    }));
    const updated = get().tabs.find((t) => t.id === tabId);
    if (updated) {
      schedulePersistTab(updated, get().activeTabId === tabId);
    }
  },

  setTabSelection: (tabId, selectionSql) => {
    set((prev) => ({
      tabs: prev.tabs.map((t) =>
        t.id === tabId ? { ...t, selectionSql } : t
      ),
    }));
  },

  setTabCursorOffset: (tabId, cursorOffset) => {
    set((prev) => ({
      tabs: prev.tabs.map((t) =>
        t.id === tabId ? { ...t, cursorOffset } : t
      ),
    }));
  },

  setTabLocation: (tabId, location) => {
    const state = get();
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!tab || state.sessionLocked || tab.sessionLocked) return;
    set((prev) => ({
      preferredLocation: location,
      tabs: prev.tabs.map((t) =>
        t.id === tabId ? { ...t, location } : t
      ),
    }));
    const updated = get().tabs.find((t) => t.id === tabId);
    if (updated) {
      schedulePersistTab(updated, get().activeTabId === tabId);
    }
  },

  setTabMaxBytesBilled: (tabId, maxBytesBilled) => {
    set((prev) => ({
      tabs: prev.tabs.map((t) =>
        t.id === tabId ? { ...t, maxBytesBilled } : t
      ),
    }));
    const updated = get().tabs.find((t) => t.id === tabId);
    if (updated) {
      schedulePersistTab(updated, get().activeTabId === tabId);
    }
  },

  setTabRowLimit: (tabId, rowLimit) => {
    set((prev) => ({
      tabs: prev.tabs.map((t) =>
        t.id === tabId ? { ...t, rowLimit } : t
      ),
    }));
    const updated = get().tabs.find((t) => t.id === tabId);
    if (updated) {
      schedulePersistTab(updated, get().activeTabId === tabId);
    }
  },

  setTabUseQueryCache: (tabId, useQueryCache) => {
    set((prev) => ({
      tabs: prev.tabs.map((t) =>
        t.id === tabId ? { ...t, useQueryCache } : t
      ),
    }));
  },

  setTabQueryParameters: (tabId, queryParameters) => {
    set((prev) => ({
      tabs: prev.tabs.map((t) =>
        t.id === tabId ? { ...t, queryParameters } : t
      ),
    }));
  },

  toggleTabSessionMode: (tabId) => {
    const state = get();
    const tab = state.tabs.find((t) => t.id === tabId);
    if (state.sessionLocked || tab?.sessionLocked) return;
    const nextEnabled = !state.sessionEnabled;
    set((prev) => {
      const nextShared: SharedSessionSlice = {
        ...getSharedSessionSlice(prev),
        sessionEnabled: nextEnabled,
      };
      return {
        sessionEnabled: nextEnabled,
        preferredSessionMode: nextEnabled,
        tabs: prev.tabs.map((t) => applySharedSessionToTab(t, nextShared)),
      };
    });
  },

  adoptActiveSession: (sessionId, location, uploadedTempTable) => {
    const cleanSid = sessionId.trim();
    if (!cleanSid) return;
    const cleanLoc = location.trim() || "US";
    const cleanTable = uploadedTempTable?.trim();
    set((prev) => {
      const nextShared: SharedSessionSlice = {
        sessionEnabled: true,
        sessionId: cleanSid,
        sessionLocation: cleanLoc,
        sessionLocked: true,
        sessionAborting: false,
        sessionExpired: false,
      };
      const existingTables = prev.sessionTempTables;
      const nextTables =
        cleanTable &&
        !existingTables.some(
          (t) => t.toLowerCase() === cleanTable.toLowerCase()
        )
          ? [...existingTables, cleanTable]
          : existingTables;
      return {
        ...nextShared,
        sessionTempTables: nextTables,
        preferredSessionMode: true,
        preferredLocation: cleanLoc,
        tabs: prev.tabs.map((t) => applySharedSessionToTab(t, nextShared)),
      };
    });
  },

  endTabSession: async (tabId) => {
    const state = get();
    const tab = state.tabs.find((t) => t.id === tabId);
    const sid = state.sessionId ?? tab?.sessionId;
    if (!sid) return;
    const loc =
      state.sessionLocation ?? tab?.location ?? state.preferredLocation ?? "US";

    set((prev) => {
      const abortingShared: SharedSessionSlice = {
        ...getSharedSessionSlice(prev),
        sessionAborting: true,
      };
      return {
        sessionAborting: true,
        tabs: prev.tabs.map((t) => applySharedSessionToTab(t, abortingShared)),
      };
    });

    try {
      await tauriApi.abortSession(sid, loc);
    } catch {
      // Even if remote abort fails (e.g. expired), allow user to reset session state
    } finally {
      set((prev) => ({
        ...EMPTY_SHARED_SESSION,
        sessionTempTables: [],
        preferredSessionMode: false,
        tabs: prev.tabs.map((t) =>
          applySharedSessionToTab(t, EMPTY_SHARED_SESSION)
        ),
      }));
    }
  },

  resetExpiredSession: (tabId) => {
    set((prev) => {
      const nextShared: SharedSessionSlice = {
        sessionEnabled: prev.sessionEnabled,
        sessionId: null,
        sessionLocation: null,
        sessionLocked: false,
        sessionAborting: false,
        sessionExpired: false,
      };
      return {
        ...nextShared,
        sessionTempTables: [],
        tabs: prev.tabs.map((t) => {
          const synced = applySharedSessionToTab(t, nextShared);
          return t.id === tabId ? { ...synced, runError: null } : synced;
        }),
      };
    });
  },

  triggerDryRun: async (tabId, sqlOverride) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab) return;

    const targetSql =
      sqlOverride ?? (tab.selectionSql.trim() ? tab.selectionSql : tab.sql);
    const seq = tab.dryRunSeq + 1;

    if (!targetSql.trim()) {
      set((prev) => ({
        tabs: prev.tabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                dryRunSeq: seq,
                dryRunStatus: "idle",
                dryRun: null,
                dryRunError: null,
              }
            : t
        ),
      }));
      return;
    }

    set((prev) => ({
      tabs: prev.tabs.map((t) =>
        t.id === tabId
          ? { ...t, dryRunSeq: seq, dryRunStatus: "validating", dryRunError: null }
          : t
      ),
    }));

    try {
      const latestState = get();
      const activeParams = tab.queryParameters.filter(
        (p) => p.name.trim().length > 0
      );
      const resp = await tauriApi.dryRunQuery({
        sql: targetSql,
        location:
          latestState.sessionLocked && latestState.sessionLocation
            ? latestState.sessionLocation
            : tab.location,
        sessionId: latestState.sessionId ?? tab.sessionId,
        ...(activeParams.length > 0 ? { queryParameters: activeParams } : {}),
      });
      const current = get().tabs.find((t) => t.id === tabId);
      if (!current || current.dryRunSeq !== seq) return;
      set((prev) => ({
        tabs: prev.tabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                dryRun: resp,
                dryRunStatus: resp.valid ? "valid" : "error",
                dryRunError: null,
              }
            : t
        ),
      }));
    } catch (err) {
      const current = get().tabs.find((t) => t.id === tabId);
      if (!current || current.dryRunSeq !== seq) return;
      const normalized = normalizeIpcError(err);
      set((prev) => ({
        tabs: prev.tabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                dryRunStatus: "error",
                dryRunError: normalized.message,
              }
            : t
        ),
      }));
    }
  },

  executeQuery: async (tabId, mode = "current", options) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab || tab.running) return null;

    let sqlToRun: string;
    if (options?.sqlOverride !== undefined) {
      sqlToRun = options.sqlOverride;
    } else if (mode === "all") {
      sqlToRun = tab.sql;
    } else if (tab.selectionSql.trim()) {
      sqlToRun = tab.selectionSql;
    } else {
      sqlToRun = getStatementAtOffset(tab.sql, tab.cursorOffset)?.sql ?? tab.sql;
    }

    if (!sqlToRun.trim()) {
      set((prev) => ({
        tabs: prev.tabs.map((t) =>
          t.id === tabId ? { ...t, runError: "Nothing to run: editor is empty." } : t
        ),
      }));
      return null;
    }

    const currentSettings = useSettingsStore.getState().settings;
    const effectiveLimit = resolveEffectiveMaxBytesBilled(
      tab.maxBytesBilled,
      currentSettings.defaultMaxBytesBilled
    );

    if (
      currentSettings.confirmBeforeExceedingGuard &&
      !options?.bypassGuardCheck &&
      effectiveLimit !== null &&
      tab.dryRun?.valid &&
      tab.dryRun.totalBytesProcessed !== null &&
      tab.dryRun.totalBytesProcessed > effectiveLimit
    ) {
      set({
        pendingGuardConfirmation: {
          tabId,
          mode,
          estimatedBytes: tab.dryRun.totalBytesProcessed,
          estimatedCostUsd: tab.dryRun.estimatedCostUsd ?? 0,
          limitBytes: effectiveLimit,
          sqlOverride: options?.sqlOverride,
        },
      });
      return null;
    }

    const maxBytesPayload =
      options?.overrideMaxBytesBilled !== undefined
        ? options.overrideMaxBytesBilled
        : tab.maxBytesBilled;
    const rowLimitPayload =
      options?.overrideRowLimit !== undefined
        ? options.overrideRowLimit
        : tab.rowLimit;

    const preRunState = get();
    const activeSessionId = preRunState.sessionId ?? tab.sessionId;
    const effectiveLocation =
      preRunState.sessionLocked && preRunState.sessionLocation
        ? preRunState.sessionLocation
        : tab.location;
    const shouldCreateSession =
      (preRunState.sessionEnabled || tab.sessionEnabled) && !activeSessionId;

    set((prev) => ({
      sessionExpired: false,
      tabs: prev.tabs.map((t) =>
        t.id === tabId
          ? {
              ...t,
              running: true,
              cancelling: false,
              runError: null,
              sessionExpired: false,
            }
          : t.sessionExpired
            ? { ...t, sessionExpired: false }
            : t
      ),
    }));

    try {
      const activeParams = tab.queryParameters.filter(
        (p) => p.name.trim().length > 0
      );
      const res = await tauriApi.executeQuery({
        tabId,
        sql: sqlToRun,
        location: effectiveLocation,
        maxBytesBilled: maxBytesPayload,
        rowLimit: rowLimitPayload,
        createSession: shouldCreateSession,
        sessionId: activeSessionId,
        useQueryCache: tab.useQueryCache,
        ...(activeParams.length > 0 ? { queryParameters: activeParams } : {}),
      });

      const resolvedSessionId = res.sessionId ?? activeSessionId;
      const locked = Boolean(resolvedSessionId);
      const resultsToOpen =
        res.childResults && res.childResults.length > 0 ? res.childResults : [res];
      const primaryResult = resultsToOpen[0];
      set((prev) => {
        const nextSessionLocation = locked
          ? (res.location ?? prev.sessionLocation ?? effectiveLocation)
          : prev.sessionLocation;
        const nextShared: SharedSessionSlice = {
          sessionEnabled: prev.sessionEnabled || locked,
          sessionId: resolvedSessionId,
          sessionLocation: nextSessionLocation,
          sessionLocked: locked,
          sessionAborting: false,
          sessionExpired: false,
        };
        return {
          ...appendResultTabsState(prev, tabId, sqlToRun, resultsToOpen),
          ...nextShared,
          preferredSessionMode: nextShared.sessionEnabled,
          preferredLocation:
            locked && nextSessionLocation
              ? nextSessionLocation
              : prev.preferredLocation,
          tabs: prev.tabs.map((t) => {
            const synced = applySharedSessionToTab(t, nextShared);
            return t.id === tabId
              ? {
                  ...synced,
                  running: false,
                  cancelling: false,
                  runError: null,
                  result: primaryResult,
                  location: res.location ?? synced.location,
                }
              : synced;
          }),
        };
      });
      return res;
    } catch (err) {
      const normalized = normalizeIpcError(err);
      const expired = isSessionExpiredMessage(normalized.message);
      set((prev) => ({
        resultsPanelView: "results",
        ...(expired ? { sessionExpired: true } : {}),
        tabs: prev.tabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                running: false,
                cancelling: false,
                runError: normalized.message,
                sessionExpired: expired,
              }
            : expired
              ? { ...t, sessionExpired: true }
              : t
        ),
      }));
      return null;
    } finally {
      if (useSettingsStore.getState().settings.autoSaveOnRun) {
        const latest = get().tabs.find((t) => t.id === tabId);
        if (latest && latest.filePath && isTabDirty(latest)) {
          await get().saveTab(tabId).catch(() => null);
        }
      }
    }
  },

  dismissGuardConfirmation: () => set({ pendingGuardConfirmation: null }),

  confirmGuardExecution: async (bypassLimitOnce) => {
    const pending = get().pendingGuardConfirmation;
    if (!pending) return;
    set({ pendingGuardConfirmation: null });
    await get().executeQuery(pending.tabId, pending.mode, {
      bypassGuardCheck: true,
      overrideMaxBytesBilled: bypassLimitOnce ? -1 : undefined,
      sqlOverride: pending.sqlOverride,
    });
  },

  cancelQuery: async (tabId) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab || !tab.running || tab.cancelling) return;
    set((prev) => ({
      tabs: prev.tabs.map((t) =>
        t.id === tabId ? { ...t, cancelling: true } : t
      ),
    }));
    try {
      await tauriApi.cancelQuery(tabId);
    } catch {
      // execution promise settles cleanly
    }
  },

  setTabPreviewResult: (tabId, result, sql = "") => {
    set((prev) => ({
      ...appendResultTabsState(prev, tabId, sql, [result]),
      tabs: prev.tabs.map((t) =>
        t.id === tabId
          ? {
              ...t,
              running: false,
              cancelling: false,
              runError: null,
              result,
            }
          : t
      ),
    }));
  },

  setTabRunError: (tabId, message) => {
    set((prev) => ({
      tabs: prev.tabs.map((t) =>
        t.id === tabId
          ? {
              ...t,
              running: false,
              cancelling: false,
              runError: message,
            }
          : t
      ),
    }));
  },

  selectResultTab: (resultTabId) => {
    if (!get().resultTabs.some((r) => r.id === resultTabId)) return;
    set({ activeResultTabId: resultTabId, resultsPanelView: "results" });
  },

  renameResultTab: (resultTabId, label) => {
    const trimmed = label.trim();
    if (!trimmed) return;
    set((prev) => ({
      resultTabs: prev.resultTabs.map((r) =>
        r.id === resultTabId ? { ...r, label: trimmed } : r
      ),
    }));
  },

  closeResultTab: (resultTabId) => {
    const state = get();
    const idx = state.resultTabs.findIndex((r) => r.id === resultTabId);
    if (idx < 0) return;

    const target = state.resultTabs[idx];
    const remaining = state.resultTabs.filter((r) => r.id !== resultTabId);
    let nextActiveId = state.activeResultTabId;
    if (state.activeResultTabId === resultTabId) {
      const fallback = remaining[Math.min(idx, remaining.length - 1)];
      nextActiveId = fallback ? fallback.id : null;
    }

    set({ resultTabs: remaining, activeResultTabId: nextActiveId });
    void tauriApi.resultsEvict(target.result.resultId).catch(() => {});
    void import("./useEdaStore")
      .then(({ useEdaStore }) =>
        useEdaStore.getState().handleResultTabClosed([target.result.resultId])
      )
      .catch(() => {});
  },

  closeOtherResultTabs: (resultTabId) => {
    const state = get();
    const kept = state.resultTabs.find((r) => r.id === resultTabId);
    if (!kept) return;

    const removed = state.resultTabs.filter((r) => r.id !== resultTabId);
    set({
      resultTabs: [kept],
      activeResultTabId: kept.id,
      resultsPanelView: "results",
    });
    for (const r of removed) {
      void tauriApi.resultsEvict(r.result.resultId).catch(() => {});
    }
    if (removed.length > 0) {
      const ids = removed.map((r) => r.result.resultId);
      void import("./useEdaStore")
        .then(({ useEdaStore }) =>
          useEdaStore.getState().handleResultTabClosed(ids)
        )
        .catch(() => {});
    }
  },

  closeAllResultTabs: () => {
    const removed = get().resultTabs;
    if (removed.length === 0) return;
    set({ resultTabs: [], activeResultTabId: null });
    for (const r of removed) {
      void tauriApi.resultsEvict(r.result.resultId).catch(() => {});
    }
    const ids = removed.map((r) => r.result.resultId);
    void import("./useEdaStore")
      .then(({ useEdaStore }) =>
        useEdaStore.getState().handleResultTabClosed(ids)
      )
      .catch(() => {});
  },

  setResultsPanelView: (view) => set({ resultsPanelView: view }),
}));
