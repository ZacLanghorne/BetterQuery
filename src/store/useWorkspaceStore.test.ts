import { beforeEach, describe, expect, it, vi } from "vitest";
import { tauriApi } from "../lib/tauri-api";
import { useWorkspaceStore } from "./useWorkspaceStore";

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
    },
  };
});

describe("useWorkspaceStore", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      tabs: [],
      activeTabId: "",
      initialized: false,
      preferredSessionMode: false,
      preferredLocation: "US",
      pendingGuardConfirmation: null,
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
});
