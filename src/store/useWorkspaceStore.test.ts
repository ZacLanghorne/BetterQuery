import { beforeEach, describe, expect, it, vi } from "vitest";
import { tauriApi } from "../lib/tauri-api";
import { DEFAULT_APP_SETTINGS, useSettingsStore } from "./useSettingsStore";
import { isTabDirty, useWorkspaceStore } from "./useWorkspaceStore";

vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: vi.fn().mockResolvedValue("C:\\sql\\saved.sql"),
  open: vi.fn().mockResolvedValue(null),
}));

vi.mock("../lib/tauri-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/tauri-api")>();
  return {
    ...actual,
    tauriApi: {
      ...actual.tauriApi,
      tabsLoad: vi.fn().mockResolvedValue([]),
      tabSave: vi.fn().mockImplementation(async (tab) => tab),
      tabDelete: vi.fn().mockResolvedValue(undefined),
      tabsSetActive: vi.fn().mockResolvedValue(undefined),
      fsReadFile: vi.fn(),
      fsWriteFile: vi.fn(),
      executeQuery: vi.fn(),
      abortSession: vi.fn().mockResolvedValue({
        aborted: true,
        alreadyExpired: false,
        message: "Aborted",
      }),
      dryRunQuery: vi.fn().mockResolvedValue({
        valid: true,
        totalBytesProcessed: 0,
        estimatedCostUsd: 0,
        statementType: "SELECT",
        referencedTables: [],
        diagnostics: [],
      }),
      cancelQuery: vi.fn().mockResolvedValue(true),
      resultsEvict: vi.fn().mockResolvedValue(undefined),
    },
  };
});

describe("useWorkspaceStore", () => {
  beforeEach(() => {
    useSettingsStore.setState({
      settings: { ...DEFAULT_APP_SETTINGS },
      effectiveTheme: "dark",
      loaded: true,
    });
    useWorkspaceStore.setState({
      tabs: [],
      activeTabId: "",
      splitEnabled: false,
      activePane: "left",
      leftTabId: "",
      rightTabId: null,
      paneByTabId: {},
      initialized: false,
      preferredSessionMode: false,
      preferredLocation: "US",
      pendingGuardConfirmation: null,
      pendingCloseDirtyTabId: null,
      resultTabs: [],
      activeResultTabId: null,
      resultsPanelView: "results",
      nextResultNumber: 1,
    });
    vi.clearAllMocks();
  });

  it("starts with fresh non-session state on init even if tabs were persisted", async () => {
    vi.mocked(tauriApi.tabsLoad).mockResolvedValueOnce([
      {
        id: "t1",
        profileId: "p1",
        title: "Saved Tab",
        sqlContent: "SELECT 1",
        sortOrder: 0,
        location: "EU",
        maxBytesBilled: null,
        rowLimit: 500,
        filePath: null,
        isActive: true,
        updatedAt: 100,
      },
    ]);

    await useWorkspaceStore.getState().initTabs("p1", "US");
    const state = useWorkspaceStore.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0].sessionEnabled).toBe(false);
    expect(state.tabs[0].sessionId).toBeNull();
    expect(state.tabs[0].sessionLocked).toBe(false);
    expect(state.tabs[0].rowLimit).toBe(500);
  });

  it("locks location when session begins, inherits session mode across new tabs, and unlocks on endTabSession", async () => {
    await useWorkspaceStore.getState().initTabs("p1", "US");
    const tab1Id = useWorkspaceStore.getState().activeTabId;

    useWorkspaceStore.getState().setTabLocation(tab1Id, "EU");
    useWorkspaceStore.getState().toggleTabSessionMode(tab1Id);
    expect(useWorkspaceStore.getState().tabs[0].sessionEnabled).toBe(true);

    // New tab created in the same runtime inherits Session Mode & location
    const tab2Id = await useWorkspaceStore.getState().createTab("SELECT 2");
    const tab2 = useWorkspaceStore.getState().tabs.find((t) => t.id === tab2Id)!;
    expect(tab2.sessionEnabled).toBe(true);
    expect(tab2.location).toBe("EU");

    // Execute in tab 1 -> returns sessionId and locks location
    vi.mocked(tauriApi.executeQuery).mockResolvedValueOnce({
      resultId: "res_1",
      jobId: "bq_1",
      billingProjectId: "proj",
      location: "EU",
      sessionId: "sess_xyz_123",
      elapsedMs: 120,
      totalBytesProcessed: 0,
      totalBytesBilled: 0,
      cacheHit: false,
      estimatedCostUsd: 0,
      statementType: "CREATE_TABLE",
      consoleUrl: "https://console.cloud.google.com",
      schema: [],
      rows: [],
      totalRows: 0,
      loadedRows: 0,
      truncated: false,
      appliedRowLimit: null,
    });

    await useWorkspaceStore.getState().executeQuery(tab1Id);
    const updatedTab1 = useWorkspaceStore.getState().tabs.find((t) => t.id === tab1Id)!;
    expect(updatedTab1.sessionId).toBe("sess_xyz_123");
    expect(updatedTab1.sessionLocked).toBe(true);

    // Attempting to change location while locked is ignored
    useWorkspaceStore.getState().setTabLocation(tab1Id, "US");
    expect(
      useWorkspaceStore.getState().tabs.find((t) => t.id === tab1Id)!.location
    ).toBe("EU");

    // End session unlocks location and clears sessionId
    await useWorkspaceStore.getState().endTabSession(tab1Id);
    const endedTab1 = useWorkspaceStore.getState().tabs.find((t) => t.id === tab1Id)!;
    expect(tauriApi.abortSession).toHaveBeenCalledWith("sess_xyz_123", "EU");
    expect(endedTab1.sessionId).toBeNull();
    expect(endedTab1.sessionLocked).toBe(false);
    expect(endedTab1.sessionEnabled).toBe(false);
  });

  it("executes only the statement under cursor when nothing is highlighted, or selection when highlighted", async () => {
    await useWorkspaceStore.getState().initTabs("p1", "US");
    const tabId = useWorkspaceStore.getState().activeTabId;
    const script = "SELECT 1 AS first_q;\nSELECT 2 AS second_q;\nSELECT 3 AS third_q;";
    useWorkspaceStore.getState().setTabSql(tabId, script);

    vi.mocked(tauriApi.executeQuery).mockResolvedValue({
      resultId: "res_stmt",
      jobId: "bq_stmt",
      billingProjectId: "proj",
      location: "US",
      sessionId: null,
      elapsedMs: 50,
      totalBytesProcessed: 0,
      totalBytesBilled: 0,
      cacheHit: false,
      estimatedCostUsd: 0,
      statementType: "SELECT",
      consoleUrl: "https://console.cloud.google.com",
      schema: [],
      rows: [],
      totalRows: 0,
      loadedRows: 0,
      truncated: false,
      appliedRowLimit: 200,
    });

    // Position cursor inside second statement
    const secondOffset = script.indexOf("second_q");
    useWorkspaceStore.getState().setTabCursorOffset(tabId, secondOffset);
    await useWorkspaceStore.getState().executeQuery(tabId);
    expect(tauriApi.executeQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ sql: "SELECT 2 AS second_q;" })
    );

    // Highlight overrides cursor statement
    useWorkspaceStore.getState().setTabSelection(tabId, "SELECT 99");
    await useWorkspaceStore.getState().executeQuery(tabId);
    expect(tauriApi.executeQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ sql: "SELECT 99" })
    );
  });

  it("pauses for confirmation when dry-run bytes exceed maximumBytesBilled guard", async () => {
    await useWorkspaceStore.getState().initTabs("p1", "US");
    const tabId = useWorkspaceStore.getState().activeTabId;
    useWorkspaceStore.getState().setTabSql(tabId, "SELECT * FROM big_table");
    // 100 MiB guard
    useWorkspaceStore.getState().setTabMaxBytesBilled(tabId, 100 * 1024 * 1024);

    // Dry run estimates 2 GiB
    vi.mocked(tauriApi.dryRunQuery).mockResolvedValueOnce({
      valid: true,
      totalBytesProcessed: 2 * 1024 * 1024 * 1024,
      estimatedCostUsd: 0.0122,
      statementType: "SELECT",
      referencedTables: ["p.d.big_table"],
      diagnostics: [],
    });
    await useWorkspaceStore.getState().triggerDryRun(tabId);

    await useWorkspaceStore.getState().executeQuery(tabId);
    expect(tauriApi.executeQuery).not.toHaveBeenCalled();
    expect(useWorkspaceStore.getState().pendingGuardConfirmation).toMatchObject({
      tabId,
      limitBytes: 100 * 1024 * 1024,
    });

    vi.mocked(tauriApi.executeQuery).mockResolvedValueOnce({
      resultId: "res_ok",
      jobId: "bq_ok",
      billingProjectId: "proj",
      location: "US",
      sessionId: null,
      elapsedMs: 10,
      totalBytesProcessed: 0,
      totalBytesBilled: 0,
      cacheHit: false,
      estimatedCostUsd: 0,
      statementType: "SELECT",
      consoleUrl: "https://console.cloud.google.com",
      schema: [],
      rows: [],
      totalRows: 0,
      loadedRows: 0,
      truncated: false,
      appliedRowLimit: 200,
    });
    await useWorkspaceStore.getState().confirmGuardExecution(true);
    expect(tauriApi.executeQuery).toHaveBeenCalledWith(
      expect.objectContaining({ maxBytesBilled: -1 })
    );
  });

  it("passes tab rowLimit and supports one-time overrideRowLimit=-1", async () => {
    await useWorkspaceStore.getState().initTabs("p1", "US");
    const tabId = useWorkspaceStore.getState().activeTabId;
    useWorkspaceStore.getState().setTabSql(tabId, "SELECT * FROM t");
    useWorkspaceStore.getState().setTabRowLimit(tabId, 500);

    vi.mocked(tauriApi.executeQuery).mockResolvedValue({
      resultId: "res_lim",
      jobId: "bq_lim",
      billingProjectId: "proj",
      location: "US",
      sessionId: null,
      elapsedMs: 10,
      totalBytesProcessed: 0,
      totalBytesBilled: 0,
      cacheHit: false,
      estimatedCostUsd: 0,
      statementType: "SELECT",
      consoleUrl: "https://console.cloud.google.com",
      schema: [],
      rows: [],
      totalRows: 0,
      loadedRows: 0,
      truncated: false,
      appliedRowLimit: 500,
    });

    await useWorkspaceStore.getState().executeQuery(tabId);
    expect(tauriApi.executeQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ rowLimit: 500 })
    );

    await useWorkspaceStore
      .getState()
      .executeQuery(tabId, "current", { overrideRowLimit: -1 });
    expect(tauriApi.executeQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ rowLimit: -1 })
    );
  });

  it("deduplicates opened files, tracks dirty state, saves, syncs renames, and guards closing dirty tabs", async () => {
    await useWorkspaceStore.getState().initTabs("p1", "US");

    vi.mocked(tauriApi.fsReadFile).mockResolvedValueOnce({
      path: "C:\\sql\\models\\daily.sql",
      name: "daily.sql",
      content: "SELECT 1;",
      modifiedAt: 100,
      sizeBytes: 9,
    });

    const tabId = await useWorkspaceStore
      .getState()
      .openFileInTab("C:\\sql\\models\\daily.sql");
    // Reopening same path (case-insensitive) reuses existing tab
    const againId = await useWorkspaceStore
      .getState()
      .openFileInTab("c:/sql/models/daily.sql");
    expect(againId).toBe(tabId);
    expect(tauriApi.fsReadFile).toHaveBeenCalledTimes(1);

    let tab = useWorkspaceStore.getState().tabs.find((t) => t.id === tabId)!;
    expect(isTabDirty(tab)).toBe(false);

    // Editing makes tab dirty and triggers unsaved close guard
    useWorkspaceStore.getState().setTabSql(tabId, "SELECT 2;");
    tab = useWorkspaceStore.getState().tabs.find((t) => t.id === tabId)!;
    expect(isTabDirty(tab)).toBe(true);

    await useWorkspaceStore.getState().requestCloseTab(tabId);
    expect(useWorkspaceStore.getState().pendingCloseDirtyTabId).toBe(tabId);

    // Cancel close & save directly to file
    await useWorkspaceStore.getState().confirmCloseDirtyTab("cancel");
    expect(useWorkspaceStore.getState().pendingCloseDirtyTabId).toBeNull();

    vi.mocked(tauriApi.fsWriteFile).mockResolvedValueOnce({
      path: "C:\\sql\\models\\daily.sql",
      name: "daily.sql",
      modifiedAt: 200,
      sizeBytes: 9,
    });
    await useWorkspaceStore.getState().saveTab(tabId);
    tab = useWorkspaceStore.getState().tabs.find((t) => t.id === tabId)!;
    expect(isTabDirty(tab)).toBe(false);

    // Rename parent folder updates tab filePath
    useWorkspaceStore
      .getState()
      .syncRenamedPath("C:\\sql\\models", "C:\\sql\\curated", true);
    tab = useWorkspaceStore.getState().tabs.find((t) => t.id === tabId)!;
    expect(tab.filePath).toBe("C:\\sql\\curated\\daily.sql");
  });

  it("opens incrementally numbered result tabs for queries and previews and evicts on close", async () => {
    await useWorkspaceStore.getState().initTabs("p1", "US");
    const tabId = useWorkspaceStore.getState().activeTabId;
    useWorkspaceStore.getState().setTabSql(tabId, "SELECT 1;\nSELECT 2;\nSELECT 3;");

    const makeMockResult = (resultId: string, jobId: string) => ({
      resultId,
      jobId,
      billingProjectId: "proj",
      location: "US",
      sessionId: null,
      elapsedMs: 12,
      totalBytesProcessed: 0,
      totalBytesBilled: 0,
      cacheHit: false,
      estimatedCostUsd: 0,
      statementType: "SELECT",
      consoleUrl: "https://console.cloud.google.com",
      schema: [],
      rows: [],
      totalRows: 1,
      loadedRows: 1,
      truncated: false,
      appliedRowLimit: null,
    });

    vi.mocked(tauriApi.executeQuery).mockResolvedValueOnce(
      makeMockResult("res_1", "job_1")
    );
    await useWorkspaceStore.getState().executeQuery(tabId, "current", {
      sqlOverride: "SELECT 1;",
    });

    vi.mocked(tauriApi.executeQuery).mockResolvedValueOnce(
      makeMockResult("res_2", "job_2")
    );
    await useWorkspaceStore.getState().executeQuery(tabId, "current", {
      sqlOverride: "SELECT 2;",
    });

    useWorkspaceStore
      .getState()
      .setTabPreviewResult(
        tabId,
        makeMockResult("res_3", "preview_tbl"),
        "SELECT * FROM `p.d.tbl` LIMIT 100;"
      );

    let state = useWorkspaceStore.getState();
    expect(state.resultTabs.map((r) => r.label)).toEqual([
      "Result 1",
      "Result 2",
      "Result 3",
    ]);
    expect(state.activeResultTabId).toBe("res_3");
    expect(state.nextResultNumber).toBe(4);

    // Close active Result 3 -> evicts res_3 and falls back to Result 2
    useWorkspaceStore.getState().closeResultTab("res_3");
    expect(tauriApi.resultsEvict).toHaveBeenCalledWith("res_3");
    state = useWorkspaceStore.getState();
    expect(state.resultTabs.map((r) => r.id)).toEqual(["res_1", "res_2"]);
    expect(state.activeResultTabId).toBe("res_2");

    // Next query still increments monotonically to Result 4
    vi.mocked(tauriApi.executeQuery).mockResolvedValueOnce(
      makeMockResult("res_4", "job_4")
    );
    await useWorkspaceStore.getState().executeQuery(tabId, "current", {
      sqlOverride: "SELECT 4;",
    });
    state = useWorkspaceStore.getState();
    expect(state.resultTabs.map((r) => r.label)).toEqual([
      "Result 1",
      "Result 2",
      "Result 4",
    ]);
    expect(state.activeResultTabId).toBe("res_4");

    // closeOtherResultTabs keeps Result 2 and evicts res_1 and res_4
    useWorkspaceStore.getState().closeOtherResultTabs("res_2");
    expect(tauriApi.resultsEvict).toHaveBeenCalledWith("res_1");
    expect(tauriApi.resultsEvict).toHaveBeenCalledWith("res_4");
    state = useWorkspaceStore.getState();
    expect(state.resultTabs.map((r) => r.id)).toEqual(["res_2"]);
    expect(state.activeResultTabId).toBe("res_2");

    // closeAllResultTabs clears and evicts remaining tab
    useWorkspaceStore.getState().closeAllResultTabs();
    expect(tauriApi.resultsEvict).toHaveBeenCalledWith("res_2");
    expect(useWorkspaceStore.getState().resultTabs).toEqual([]);
    expect(useWorkspaceStore.getState().activeResultTabId).toBeNull();
  });

  it("honors autoSaveOnRun, formatOnSave, and confirmCloseDirtyTab=false", async () => {
    await useWorkspaceStore.getState().initTabs("p1", "US");

    vi.mocked(tauriApi.fsReadFile).mockResolvedValueOnce({
      path: "C:\\sql\\auto.sql",
      name: "auto.sql",
      content: "select 1;",
      modifiedAt: 100,
      sizeBytes: 9,
    });
    const tabId = await useWorkspaceStore
      .getState()
      .openFileInTab("C:\\sql\\auto.sql");

    useSettingsStore.setState({
      settings: {
        ...DEFAULT_APP_SETTINGS,
        autoSaveOnRun: true,
        formatOnSave: true,
        confirmCloseDirtyTab: false,
      },
    });

    useWorkspaceStore
      .getState()
      .setTabSql(tabId, "select id from `p.d.t` where id = 1;");

    vi.mocked(tauriApi.executeQuery).mockResolvedValueOnce({
      resultId: "res_auto",
      jobId: "job_auto",
      billingProjectId: "proj",
      location: "US",
      sessionId: null,
      elapsedMs: 10,
      totalBytesProcessed: 0,
      totalBytesBilled: 0,
      cacheHit: false,
      estimatedCostUsd: 0,
      statementType: "SELECT",
      consoleUrl: "https://console.cloud.google.com",
      schema: [],
      rows: [],
      totalRows: 0,
      loadedRows: 0,
      truncated: false,
      appliedRowLimit: null,
    });
    vi.mocked(tauriApi.fsWriteFile).mockResolvedValueOnce({
      path: "C:\\sql\\auto.sql",
      name: "auto.sql",
      modifiedAt: 200,
      sizeBytes: 40,
    });

    await useWorkspaceStore.getState().executeQuery(tabId);
    expect(tauriApi.fsWriteFile).toHaveBeenCalledWith(
      "C:\\sql\\auto.sql",
      "SELECT id\nFROM `p.d.t`\nWHERE id = 1;"
    );

    const savedTab = useWorkspaceStore.getState().tabs.find((t) => t.id === tabId)!;
    expect(isTabDirty(savedTab)).toBe(false);

    // Dirty again -> confirmCloseDirtyTab=false skips UnsavedChangesModal
    useWorkspaceStore.getState().setTabSql(tabId, "select 2;");
    expect(isTabDirty(useWorkspaceStore.getState().tabs.find((t) => t.id === tabId)!)).toBe(true);
    await useWorkspaceStore.getState().requestCloseTab(tabId);
    expect(useWorkspaceStore.getState().pendingCloseDirtyTabId).toBeNull();
    expect(tauriApi.tabDelete).toHaveBeenCalledWith(tabId);
  });

  it("supports splitting tabs into left/right panes, focusing panes, and auto-collapsing", async () => {
    await useWorkspaceStore.getState().initTabs("p1", "US");
    const firstId = useWorkspaceStore.getState().tabs[0].id;

    // Toggling split with 1 tab creates a new tab in the right pane
    await useWorkspaceStore.getState().toggleSplit();
    let state = useWorkspaceStore.getState();
    expect(state.splitEnabled).toBe(true);
    expect(state.tabs).toHaveLength(2);
    const secondId = state.tabs[1].id;
    expect(state.leftTabId).toBe(firstId);
    expect(state.rightTabId).toBe(secondId);
    expect(state.activePane).toBe("right");
    expect(state.activeTabId).toBe(secondId);
    expect(state.paneByTabId).toEqual({
      [firstId]: "left",
      [secondId]: "right",
    });

    // Focus left pane switches activeTabId to leftTabId
    useWorkspaceStore.getState().focusPane("left");
    state = useWorkspaceStore.getState();
    expect(state.activePane).toBe("left");
    expect(state.activeTabId).toBe(firstId);

    // Creating a new tab while left is focused adds it to the left pane
    const thirdId = await useWorkspaceStore.getState().createTab("SELECT 3;");
    state = useWorkspaceStore.getState();
    expect(state.splitEnabled).toBe(true);
    expect(state.leftTabId).toBe(thirdId);
    expect(state.rightTabId).toBe(secondId);
    expect(state.paneByTabId[thirdId]).toBe("left");

    // Closing the only tab on the right pane collapses split back to left pane
    await useWorkspaceStore.getState().closeTab(secondId);
    state = useWorkspaceStore.getState();
    expect(state.splitEnabled).toBe(false);
    expect(state.activePane).toBe("left");
    expect(state.rightTabId).toBeNull();
    expect(state.leftTabId).toBe(thirdId);
    expect(state.activeTabId).toBe(thirdId);

    // Moving firstId to right pane re-enables split
    useWorkspaceStore.getState().splitTabToPane(firstId, "right");
    state = useWorkspaceStore.getState();
    expect(state.splitEnabled).toBe(true);
    expect(state.activePane).toBe("right");
    expect(state.rightTabId).toBe(firstId);
    expect(state.leftTabId).toBe(thirdId);
  });
});
