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
      sessionEnabled: false,
      sessionId: null,
      sessionLocation: null,
      sessionLocked: false,
      sessionAborting: false,
      sessionExpired: false,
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

  it("persists session mode and active session across existing and newly opened tabs", async () => {
    await useWorkspaceStore.getState().initTabs("p1", "US");
    const tab1Id = useWorkspaceStore.getState().activeTabId;
    const tab2Id = await useWorkspaceStore.getState().createTab("SELECT 2");

    useWorkspaceStore.getState().setTabLocation(tab1Id, "EU");
    useWorkspaceStore.getState().toggleTabSessionMode(tab1Id);
    // Session mode arms across already-open tabs too
    expect(useWorkspaceStore.getState().tabs[0].sessionEnabled).toBe(true);
    expect(useWorkspaceStore.getState().tabs[1].sessionEnabled).toBe(true);

    // New tab created in the same runtime inherits Session Mode & location
    const tab3Id = await useWorkspaceStore.getState().createTab("SELECT 3");
    const tab3 = useWorkspaceStore.getState().tabs.find((t) => t.id === tab3Id)!;
    expect(tab3.sessionEnabled).toBe(true);
    expect(tab3.location).toBe("EU");

    // Execute in tab 1 -> returns sessionId and propagates session across ALL tabs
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

    useWorkspaceStore
      .getState()
      .setTabSql(tab1Id, "CREATE TEMP TABLE t AS SELECT 1;");
    await useWorkspaceStore.getState().executeQuery(tab1Id);
    for (const tid of [tab1Id, tab2Id, tab3Id]) {
      const t = useWorkspaceStore.getState().tabs.find((x) => x.id === tid)!;
      expect(t.sessionId).toBe("sess_xyz_123");
      expect(t.sessionLocked).toBe(true);
      expect(t.location).toBe("EU");
    }

    // Attempting to change location while locked is ignored on any tab
    useWorkspaceStore.getState().setTabLocation(tab2Id, "US");
    expect(
      useWorkspaceStore.getState().tabs.find((t) => t.id === tab2Id)!.location
    ).toBe("EU");

    // Dry-run and query execution from tab 2 reuse the shared sessionId without creating a new session
    await useWorkspaceStore.getState().triggerDryRun(tab2Id);
    expect(tauriApi.dryRunQuery).toHaveBeenLastCalledWith({
      sql: "SELECT 2",
      location: "EU",
      sessionId: "sess_xyz_123",
    });

    vi.mocked(tauriApi.executeQuery).mockResolvedValueOnce({
      resultId: "res_2",
      jobId: "bq_2",
      billingProjectId: "proj",
      location: "EU",
      sessionId: "sess_xyz_123",
      elapsedMs: 80,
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
    await useWorkspaceStore.getState().executeQuery(tab2Id);
    expect(tauriApi.executeQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({
        tabId: tab2Id,
        location: "EU",
        createSession: false,
        sessionId: "sess_xyz_123",
      })
    );

    // Closing tab 1 does NOT abort the shared session
    await useWorkspaceStore.getState().closeTab(tab1Id);
    expect(tauriApi.abortSession).not.toHaveBeenCalled();
    expect(
      useWorkspaceStore.getState().tabs.find((t) => t.id === tab2Id)!.sessionId
    ).toBe("sess_xyz_123");

    // End session from tab 2 aborts once and clears session state across all remaining tabs
    await useWorkspaceStore.getState().endTabSession(tab2Id);
    expect(tauriApi.abortSession).toHaveBeenCalledTimes(1);
    expect(tauriApi.abortSession).toHaveBeenCalledWith("sess_xyz_123", "EU");
    for (const t of useWorkspaceStore.getState().tabs) {
      expect(t.sessionId).toBeNull();
      expect(t.sessionLocked).toBe(false);
      expect(t.sessionEnabled).toBe(false);
    }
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
      "SELECT\n  id\nFROM\n  `p.d.t`\nWHERE\n  id = 1;"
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

  it("opens each SELECT child result of a SCRIPT job into its own result tab", async () => {
    await useWorkspaceStore.getState().initTabs("p1", "US");
    const tabId = useWorkspaceStore.getState().activeTabId;
    useWorkspaceStore.getState().setTabSql(tabId, "SELECT 1 AS a;\nSELECT 2 AS b;");

    vi.mocked(tauriApi.executeQuery).mockResolvedValueOnce({
      resultId: "res_child_1",
      jobId: "bq_parent",
      billingProjectId: "proj",
      location: "US",
      sessionId: null,
      elapsedMs: 120,
      totalBytesProcessed: 0,
      totalBytesBilled: 0,
      cacheHit: false,
      estimatedCostUsd: 0,
      statementType: "SCRIPT",
      consoleUrl: "https://console.cloud.google.com",
      schema: [{ name: "a", fieldType: "INT64", mode: "NULLABLE", fields: [] }],
      rows: [[1]],
      totalRows: 2,
      loadedRows: 1,
      truncated: false,
      appliedRowLimit: null,
      childResults: [
        {
          resultId: "res_child_1",
          jobId: "bq_child_1",
          billingProjectId: "proj",
          location: "US",
          sessionId: null,
          elapsedMs: 40,
          totalBytesProcessed: 0,
          totalBytesBilled: 0,
          cacheHit: false,
          estimatedCostUsd: 0,
          statementType: "SELECT",
          consoleUrl: "https://console.cloud.google.com",
          schema: [{ name: "a", fieldType: "INT64", mode: "NULLABLE", fields: [] }],
          rows: [[1]],
          totalRows: 1,
          loadedRows: 1,
          truncated: false,
          appliedRowLimit: null,
          querySql: "SELECT 1 AS a;",
        },
        {
          resultId: "res_child_2",
          jobId: "bq_child_2",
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
          schema: [{ name: "b", fieldType: "INT64", mode: "NULLABLE", fields: [] }],
          rows: [[2]],
          totalRows: 1,
          loadedRows: 1,
          truncated: false,
          appliedRowLimit: null,
          querySql: "SELECT 2 AS b;",
        },
      ],
    });

    await useWorkspaceStore.getState().executeQuery(tabId, "all");
    const state = useWorkspaceStore.getState();
    expect(state.resultTabs).toHaveLength(2);
    expect(state.resultTabs[0]).toMatchObject({
      id: "res_child_1",
      label: "Result 1",
      sql: "SELECT 1 AS a;",
    });
    expect(state.resultTabs[1]).toMatchObject({
      id: "res_child_2",
      label: "Result 2",
      sql: "SELECT 2 AS b;",
    });
    expect(state.activeResultTabId).toBe("res_child_1");
    expect(state.nextResultNumber).toBe(3);
  });

  it("prompts on app close when disk-backed tabs are dirty and supports cancel, discard_all, and save_all", async () => {
    vi.mocked(tauriApi.fsReadFile).mockResolvedValue({
      path: "C:\\sql\\dirty.sql",
      name: "dirty.sql",
      content: "SELECT 1;",
      modifiedAt: 100,
      sizeBytes: 9,
    });
    vi.mocked(tauriApi.fsWriteFile).mockResolvedValue({
      path: "C:\\sql\\dirty.sql",
      name: "dirty.sql",
      modifiedAt: 200,
      sizeBytes: 12,
    });

    await useWorkspaceStore.getState().initTabs("p1", "US");
    const tabId = await useWorkspaceStore.getState().openFileInTab("C:\\sql\\dirty.sql");

    // Clean tab does not block window close
    expect(useWorkspaceStore.getState().requestAppClose()).toBe(false);
    expect(useWorkspaceStore.getState().pendingAppClose).toBe(false);

    // Dirty tab blocks window close
    useWorkspaceStore.getState().setTabSql(tabId, "SELECT 999;");
    expect(useWorkspaceStore.getState().requestAppClose()).toBe(true);
    expect(useWorkspaceStore.getState().pendingAppClose).toBe(true);

    // Cancel leaves dirty state intact
    await expect(useWorkspaceStore.getState().confirmAppClose("cancel")).resolves.toBe(
      false
    );
    expect(useWorkspaceStore.getState().pendingAppClose).toBe(false);
    expect(isTabDirty(useWorkspaceStore.getState().tabs.find((t) => t.id === tabId)!)).toBe(
      true
    );

    // Save all writes file and allows window close
    expect(useWorkspaceStore.getState().requestAppClose()).toBe(true);
    await expect(useWorkspaceStore.getState().confirmAppClose("save_all")).resolves.toBe(
      true
    );
    expect(tauriApi.fsWriteFile).toHaveBeenCalledWith(
      "C:\\sql\\dirty.sql",
      "SELECT 999;"
    );
    expect(useWorkspaceStore.getState().pendingAppClose).toBe(false);

    // Discard all clears modal and allows window close without saving
    useWorkspaceStore.getState().setTabSql(tabId, "SELECT 42;");
    expect(useWorkspaceStore.getState().requestAppClose()).toBe(true);
    await expect(useWorkspaceStore.getState().confirmAppClose("discard_all")).resolves.toBe(
      true
    );
    expect(useWorkspaceStore.getState().pendingAppClose).toBe(false);
  });

  it("forwards per-tab useQueryCache and named queryParameters on dryRun and executeQuery", async () => {
    await useWorkspaceStore.getState().initTabs("p1", "US");
    const tabId = useWorkspaceStore.getState().activeTabId;
    useWorkspaceStore
      .getState()
      .setTabSql(tabId, "SELECT @min_score AS s WHERE region = @region");
    useWorkspaceStore.getState().setTabUseQueryCache(tabId, false);
    useWorkspaceStore.getState().setTabQueryParameters(tabId, [
      { name: "min_score", paramType: "INT64", value: "10" },
      { name: "region", paramType: "STRING", value: "EU" },
    ]);

    await useWorkspaceStore.getState().triggerDryRun(tabId);
    expect(tauriApi.dryRunQuery).toHaveBeenLastCalledWith({
      sql: "SELECT @min_score AS s WHERE region = @region",
      location: "US",
      sessionId: null,
      queryParameters: [
        { name: "min_score", paramType: "INT64", value: "10" },
        { name: "region", paramType: "STRING", value: "EU" },
      ],
    });

    vi.mocked(tauriApi.executeQuery).mockResolvedValueOnce({
      resultId: "res_params",
      jobId: "bq_params",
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
      totalRows: 0,
      loadedRows: 0,
      truncated: false,
      appliedRowLimit: null,
    });

    await useWorkspaceStore.getState().executeQuery(tabId);
    expect(tauriApi.executeQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({
        useQueryCache: false,
        queryParameters: [
          { name: "min_score", paramType: "INT64", value: "10" },
          { name: "region", paramType: "STRING", value: "EU" },
        ],
      })
    );
  });

  it("renames a result tab and ignores blank or whitespace-only labels", () => {
    useWorkspaceStore.setState({
      resultTabs: [
        {
          id: "res_1",
          number: 1,
          label: "Result 1",
          sourceTabId: "t1",
          sql: "SELECT 1",
          createdAt: 1000,
          result: {
            resultId: "res_1",
            jobId: "bq_1",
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
          },
        },
        {
          id: "res_2",
          number: 2,
          label: "Result 2",
          sourceTabId: "t1",
          sql: "SELECT 2",
          createdAt: 1001,
          result: {
            resultId: "res_2",
            jobId: "bq_2",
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
            totalRows: 0,
            loadedRows: 0,
            truncated: false,
            appliedRowLimit: null,
          },
        },
      ],
      activeResultTabId: "res_1",
    });

    useWorkspaceStore
      .getState()
      .renameResultTab("res_1", "  Monthly Revenue  ");
    expect(useWorkspaceStore.getState().resultTabs[0].label).toBe(
      "Monthly Revenue"
    );
    expect(useWorkspaceStore.getState().resultTabs[1].label).toBe("Result 2");

    useWorkspaceStore.getState().renameResultTab("res_1", "   ");
    useWorkspaceStore.getState().renameResultTab("res_1", "");
    expect(useWorkspaceStore.getState().resultTabs[0].label).toBe(
      "Monthly Revenue"
    );
  });

  it("opens dropped files in the target split pane and focuses already-open files in place", async () => {
    await useWorkspaceStore.getState().initTabs("p1", "US");
    const initialTabId = useWorkspaceStore.getState().activeTabId;

    vi.mocked(tauriApi.fsReadFile).mockResolvedValueOnce({
      path: "C:\\sql\\left_query.sql",
      name: "left_query.sql",
      content: "SELECT 'left';",
      modifiedAt: 100,
      sizeBytes: 14,
    });
    const leftFileTabId = await useWorkspaceStore
      .getState()
      .openFileInTab("C:\\sql\\left_query.sql");

    useWorkspaceStore.getState().splitTabToPane(initialTabId, "right");
    expect(useWorkspaceStore.getState().splitEnabled).toBe(true);
    expect(useWorkspaceStore.getState().paneByTabId[leftFileTabId]).toBe("left");

    vi.mocked(tauriApi.fsReadFile).mockResolvedValueOnce({
      path: "C:\\sql\\right_query.sql",
      name: "right_query.sql",
      content: "SELECT 'right';",
      modifiedAt: 101,
      sizeBytes: 15,
    });
    const rightFileTabId = await useWorkspaceStore
      .getState()
      .openFileInTab("C:\\sql\\right_query.sql", "right");
    expect(useWorkspaceStore.getState().paneByTabId[rightFileTabId]).toBe("right");
    expect(useWorkspaceStore.getState().rightTabId).toBe(rightFileTabId);

    // Opening a file already open on the left pane with targetPane="right" must focus it on left without moving it
    const reusedId = await useWorkspaceStore
      .getState()
      .openFileInTab("c:/sql/left_query.sql", "right");
    expect(reusedId).toBe(leftFileTabId);
    expect(useWorkspaceStore.getState().paneByTabId[leftFileTabId]).toBe("left");
    expect(useWorkspaceStore.getState().activePane).toBe("left");
    expect(useWorkspaceStore.getState().leftTabId).toBe(leftFileTabId);
    expect(tauriApi.fsReadFile).toHaveBeenCalledTimes(2);
  });

  it("adopts a bootstrapped session across tabs, tracks uploaded temp tables, and clears them on end", async () => {
    await useWorkspaceStore.getState().initTabs("p1", "US");
    const t1 = useWorkspaceStore.getState().activeTabId;
    const t2 = await useWorkspaceStore.getState().createTab("SELECT 2");

    useWorkspaceStore
      .getState()
      .adoptActiveSession("sess_upload_1", "EU", "sales_temp");

    let state = useWorkspaceStore.getState();
    expect(state.sessionEnabled).toBe(true);
    expect(state.sessionId).toBe("sess_upload_1");
    expect(state.sessionLocation).toBe("EU");
    expect(state.sessionLocked).toBe(true);
    expect(state.sessionTempTables).toEqual(["sales_temp"]);
    expect(state.tabs.find((t) => t.id === t1)?.sessionId).toBe(
      "sess_upload_1"
    );
    expect(state.tabs.find((t) => t.id === t2)?.location).toBe("EU");

    // Case-insensitive dedupe
    useWorkspaceStore
      .getState()
      .adoptActiveSession("sess_upload_1", "EU", "SALES_TEMP");
    expect(useWorkspaceStore.getState().sessionTempTables).toEqual([
      "sales_temp",
    ]);

    await useWorkspaceStore.getState().endTabSession(t1);
    state = useWorkspaceStore.getState();
    expect(state.sessionId).toBeNull();
    expect(state.sessionTempTables).toEqual([]);
  });

  it("opens to a blank editor on first startup when no persisted tabs exist", async () => {
    vi.mocked(tauriApi.tabsLoad).mockResolvedValueOnce([]);
    await useWorkspaceStore.getState().initTabs("p1", "US");
    const state = useWorkspaceStore.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0].title).toBe("Query 1");
    expect(state.tabs[0].sql).toBe("");
  });
});
