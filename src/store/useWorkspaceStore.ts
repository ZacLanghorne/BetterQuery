import { create } from "zustand";
import { getStatementAtOffset } from "../lib/bq-statement-splitter";
import { normalizeIpcError, tauriApi } from "../lib/tauri-api";
import type { DryRunResponse, QueryExecutionResult, WorkspaceTab } from "../types/ipc";
import { useSettingsStore } from "./useSettingsStore";

const DEFAULT_SQL = `-- BetterQuery
-- Press Ctrl+Enter to run full script or highlighted selection.
-- Enable Session Mode in the toolbar to keep temp tables & variables across runs in this tab.

SELECT
  word,
  SUM(word_count) AS total_occurrences
FROM
  \`bigquery-public-data.samples.shakespeare\`
WHERE
  LENGTH(word) > 5
GROUP BY
  word
ORDER BY
  total_occurrences DESC
LIMIT 50;
`;

export type DryRunStatus = "idle" | "validating" | "valid" | "error";

export interface TabRuntimeState {
  id: string;
  profileId: string | null;
  title: string;
  sql: string;
  sortOrder: number;
  location: string;
  maxBytesBilled: number | null;
  rowLimit: number | null;
  // Ephemeral runtime-only session & execution state (never persisted across restarts)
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
}

interface WorkspaceState {
  tabs: TabRuntimeState[];
  activeTabId: string;
  initialized: boolean;
  // Session Mode preference persists across tabs in memory, not across restarts
  preferredSessionMode: boolean;
  preferredLocation: string;
  pendingGuardConfirmation: GuardConfirmationState | null;

  initTabs: (profileId: string | null, defaultLocation: string) => Promise<void>;
  createTab: (initialSql?: string, title?: string) => Promise<string>;
  closeTab: (tabId: string) => Promise<void>;
  selectTab: (tabId: string) => void;
  renameTab: (tabId: string, title: string) => void;
  setTabSql: (tabId: string, sql: string) => void;
  setTabSelection: (tabId: string, selectionSql: string) => void;
  setTabCursorOffset: (tabId: string, cursorOffset: number) => void;
  setTabLocation: (tabId: string, location: string) => void;
  setTabMaxBytesBilled: (tabId: string, maxBytesBilled: number | null) => void;
  setTabRowLimit: (tabId: string, rowLimit: number | null) => void;
  toggleTabSessionMode: (tabId: string) => void;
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
    }
  ) => Promise<void>;
  dismissGuardConfirmation: () => void;
  confirmGuardExecution: (bypassLimitOnce: boolean) => Promise<void>;
  cancelQuery: (tabId: string) => Promise<void>;
  setTabPreviewResult: (tabId: string, result: QueryExecutionResult) => void;
  setTabRunError: (tabId: string, message: string | null) => void;
}

const saveTimers = new Map<string, number>();

function makeTabId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `tab_${crypto.randomUUID()}`;
  }
  return `tab_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function toRuntimeTab(
  persisted: WorkspaceTab,
  sessionEnabled = false
): TabRuntimeState {
  return {
    id: persisted.id,
    profileId: persisted.profileId,
    title: persisted.title,
    sql: persisted.sqlContent,
    sortOrder: persisted.sortOrder,
    location: persisted.location || "US",
    maxBytesBilled: persisted.maxBytesBilled,
    rowLimit: persisted.rowLimit ?? null,
    selectionSql: "",
    cursorOffset: 0,
    sessionEnabled,
    sessionId: null,
    sessionLocked: false,
    sessionAborting: false,
    sessionExpired: false,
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

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  tabs: [],
  activeTabId: "",
  initialized: false,
  preferredSessionMode: false,
  preferredLocation: "US",
  pendingGuardConfirmation: null,

  initTabs: async (profileId, defaultLocation) => {
    const loc = defaultLocation || "US";
    try {
      const loaded = await tauriApi.tabsLoad();
      if (loaded.length > 0) {
        // Sessions never persist across restarts
        const runtime = loaded.map((t) => toRuntimeTab(t, false));
        const active = loaded.find((t) => t.isActive) ?? loaded[0];
        set({
          tabs: runtime,
          activeTabId: active.id,
          initialized: true,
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
      sqlContent: DEFAULT_SQL,
      sortOrder: 0,
      location: loc,
      maxBytesBilled: null,
      rowLimit: null,
      isActive: true,
      updatedAt: Math.floor(Date.now() / 1000),
    };
    const initialRuntime = toRuntimeTab(initialPersisted, false);
    set({
      tabs: [initialRuntime],
      activeTabId: firstId,
      initialized: true,
      preferredSessionMode: false,
      preferredLocation: loc,
    });
    void tauriApi.tabSave(initialPersisted).catch(() => {});
  },

  createTab: async (initialSql = "", title) => {
    const state = get();
    const nextOrder =
      state.tabs.length > 0
        ? Math.max(...state.tabs.map((t) => t.sortOrder)) + 1
        : 0;
    const nextNumber = state.tabs.length + 1;
    const id = makeTabId();
    const profileId = state.tabs[0]?.profileId ?? null;
    const location = state.preferredLocation || "US";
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
      isActive: true,
      updatedAt: Math.floor(Date.now() / 1000),
    };

    const runtime = toRuntimeTab(persisted, state.preferredSessionMode);
    set((prev) => ({
      tabs: [...prev.tabs, runtime],
      activeTabId: id,
    }));
    void tauriApi.tabSave(persisted).catch(() => {});
    return id;
  },

  closeTab: async (tabId) => {
    const state = get();
    const target = state.tabs.find((t) => t.id === tabId);
    if (!target) return;

    if (target.running) {
      void tauriApi.cancelQuery(tabId).catch(() => {});
    }
    if (target.sessionId) {
      void tauriApi.abortSession(target.sessionId, target.location).catch(() => {});
    }

    const remaining = state.tabs.filter((t) => t.id !== tabId);
    if (remaining.length === 0) {
      await tauriApi.tabDelete(tabId).catch(() => {});
      await get().createTab("");
      return;
    }

    let nextActiveId = state.activeTabId;
    if (state.activeTabId === tabId) {
      const closedIdx = state.tabs.findIndex((t) => t.id === tabId);
      const fallback = remaining[Math.min(closedIdx, remaining.length - 1)];
      nextActiveId = fallback.id;
    }

    set({ tabs: remaining, activeTabId: nextActiveId });
    void tauriApi.tabDelete(tabId).catch(() => {});
    void tauriApi.tabsSetActive(nextActiveId).catch(() => {});
  },

  selectTab: (tabId) => {
    const target = get().tabs.find((t) => t.id === tabId);
    if (!target) return;
    set({
      activeTabId: tabId,
      preferredLocation: target.location,
      preferredSessionMode: target.sessionEnabled,
    });
    void tauriApi.tabsSetActive(tabId).catch(() => {});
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
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab || tab.sessionLocked) return;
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

  toggleTabSessionMode: (tabId) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab || tab.sessionLocked) return;
    const nextEnabled = !tab.sessionEnabled;
    set((prev) => ({
      preferredSessionMode: nextEnabled,
      tabs: prev.tabs.map((t) =>
        t.id === tabId ? { ...t, sessionEnabled: nextEnabled } : t
      ),
    }));
  },

  endTabSession: async (tabId) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab || !tab.sessionId) return;

    set((prev) => ({
      tabs: prev.tabs.map((t) =>
        t.id === tabId ? { ...t, sessionAborting: true } : t
      ),
    }));

    try {
      await tauriApi.abortSession(tab.sessionId, tab.location);
    } catch {
      // Even if remote abort fails (e.g. expired), allow user to reset tab session state
    } finally {
      set((prev) => ({
        preferredSessionMode: false,
        tabs: prev.tabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                sessionEnabled: false,
                sessionId: null,
                sessionLocked: false,
                sessionAborting: false,
                sessionExpired: false,
              }
            : t
        ),
      }));
    }
  },

  resetExpiredSession: (tabId) => {
    set((prev) => ({
      tabs: prev.tabs.map((t) =>
        t.id === tabId
          ? {
              ...t,
              sessionId: null,
              sessionLocked: false,
              sessionExpired: false,
              runError: null,
            }
          : t
      ),
    }));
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
      const resp = await tauriApi.dryRunQuery({
        sql: targetSql,
        location: tab.location,
        sessionId: tab.sessionId,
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
    if (!tab || tab.running) return;

    let sqlToRun: string;
    if (mode === "all") {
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
      return;
    }

    const globalDefault =
      useSettingsStore.getState().settings.defaultMaxBytesBilled;
    const effectiveLimit = resolveEffectiveMaxBytesBilled(
      tab.maxBytesBilled,
      globalDefault
    );

    if (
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
        },
      });
      return;
    }

    const maxBytesPayload =
      options?.overrideMaxBytesBilled !== undefined
        ? options.overrideMaxBytesBilled
        : tab.maxBytesBilled;
    const rowLimitPayload =
      options?.overrideRowLimit !== undefined
        ? options.overrideRowLimit
        : tab.rowLimit;

    set((prev) => ({
      tabs: prev.tabs.map((t) =>
        t.id === tabId
          ? {
              ...t,
              running: true,
              cancelling: false,
              runError: null,
              sessionExpired: false,
            }
          : t
      ),
    }));

    try {
      const res = await tauriApi.executeQuery({
        tabId,
        sql: sqlToRun,
        location: tab.location,
        maxBytesBilled: maxBytesPayload,
        rowLimit: rowLimitPayload,
        createSession: tab.sessionEnabled && !tab.sessionId,
        sessionId: tab.sessionId,
      });

      const resolvedSessionId = res.sessionId ?? tab.sessionId;
      const locked = Boolean(resolvedSessionId);
      set((prev) => ({
        tabs: prev.tabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                running: false,
                cancelling: false,
                runError: null,
                result: res,
                sessionId: resolvedSessionId,
                sessionLocked: locked,
                location: res.location ?? t.location,
              }
            : t
        ),
      }));
    } catch (err) {
      const normalized = normalizeIpcError(err);
      const expired = isSessionExpiredMessage(normalized.message);
      set((prev) => ({
        tabs: prev.tabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                running: false,
                cancelling: false,
                runError: normalized.message,
                sessionExpired: expired,
              }
            : t
        ),
      }));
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

  setTabPreviewResult: (tabId, result) => {
    set((prev) => ({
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
}));
