import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ColumnDrilldownResult,
  ColumnProfileSummary,
  EdaColumnDescriptor,
  EdaPreflightResponse,
} from "../types/ipc";

const mockTauriApi = vi.hoisted(() => ({
  edaPreflight: vi.fn(),
  edaEstimateCost: vi.fn(),
  edaProfileColumns: vi.fn(),
  edaProfileColumnDrilldown: vi.fn(),
  edaBuildSql: vi.fn(),
  edaCancel: vi.fn(),
  edaEstimateGroupByCost: vi.fn(),
  edaRunGroupBy: vi.fn(),
  edaPreviewRows: vi.fn(),
}));

const mockCreateTab = vi.hoisted(() => vi.fn().mockResolvedValue("tab_new"));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("../lib/tauri-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/tauri-api")>();
  return {
    ...actual,
    tauriApi: {
      ...actual.tauriApi,
      ...mockTauriApi,
    },
  };
});

vi.mock("./useSettingsStore", () => ({
  useSettingsStore: {
    getState: () => ({
      settings: {
        edaAutoRunMaxBytes: 1_073_741_824,
      },
    }),
  },
}));

vi.mock("./useWorkspaceStore", () => ({
  useWorkspaceStore: {
    getState: () => ({
      createTab: mockCreateTab,
    }),
  },
}));

import { useEdaStore } from "./useEdaStore";

function makeColumn(path: string, dataType = "STRING"): EdaColumnDescriptor {
  return {
    columnPath: path,
    displayName: path,
    dataType,
    mode: "NULLABLE",
    description: null,
    isPartitionColumn: false,
    partitionKind: null,
    clusterOrder: null,
    isRestricted: false,
    isNestedLeaf: false,
    arrayElementType: null,
  };
}

function makeSummary(path: string): ColumnProfileSummary {
  return {
    columnPath: path,
    dataType: "STRING",
    mode: "NULLABLE",
    totalRows: 10,
    nonNullCount: 9,
    nullCount: 1,
    nullPct: 10,
    distinctCount: 4,
    distinctIsApprox: false,
    duplicateCount: 5,
    minStr: "a",
    maxStr: "z",
    mean: null,
    stdDev: null,
    p5: null,
    p25: null,
    median: null,
    p75: null,
    p95: null,
    zeroCount: null,
    negativeCount: null,
    emptyStringCount: 0,
    whitespaceCount: 0,
    minLen: 1,
    avgLen: 3,
    maxLen: 6,
    trueCount: null,
    falseCount: null,
    arrayEmptyCount: null,
    arrayLenMin: null,
    arrayLenAvg: null,
    arrayLenMedian: null,
    arrayLenMax: null,
    topValues: [{ value: "a", count: 5, pct: 55.5 }],
    miniBins: [],
    alerts: [],
    error: null,
    isRestricted: false,
  };
}

describe("useEdaStore", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    mockTauriApi.edaCancel.mockResolvedValue(0);
    await useEdaStore.getState().close();
  });

  it("auto-runs local profiling on openForResult", async () => {
    const colA = makeColumn("id", "INT64");
    const preflight: EdaPreflightResponse = {
      sourceLabel: "Query 1",
      resourceType: "QUERY_RESULT",
      canRunLocal: true,
      canRunRemote: true,
      isLocalComplete: true,
      loadedRows: 10,
      estimatedRows: 10,
      estimatedBytes: 0,
      location: "US",
      partitionField: null,
      partitionFieldType: null,
      partitioningInfo: null,
      requirePartitionFilter: false,
      clusteringFields: [],
      metadataAdvisory: null,
      columns: [colA],
      recommendedScope: {
        mode: "local",
        sampling: { kind: "full" },
        partitionFilter: null,
        approximate: false,
      },
      initialCostEstimate: null,
    };

    mockTauriApi.edaPreflight.mockResolvedValue(preflight);
    mockTauriApi.edaProfileColumns.mockResolvedValue([makeSummary("id")]);

    await useEdaStore.getState().openForResult({
      resultId: "res_1",
      sql: "SELECT 1 AS id",
      label: "Query 1",
    });

    const st = useEdaStore.getState();
    expect(st.open).toBe(true);
    expect(mockTauriApi.edaProfileColumns).toHaveBeenCalledTimes(1);
    expect(st.profiles.id?.totalRows).toBe(10);
  });

  it("pauses at cost gate when remote scan exceeds threshold and supports on-demand single-column profiling", async () => {
    const colA = makeColumn("a");
    const colB = makeColumn("b");
    const preflight: EdaPreflightResponse = {
      sourceLabel: "`p.d.huge`",
      resourceType: "TABLE",
      canRunLocal: false,
      canRunRemote: true,
      isLocalComplete: false,
      loadedRows: null,
      estimatedRows: 50_000_000,
      estimatedBytes: 5_000_000_000,
      location: "US",
      partitionField: null,
      partitionFieldType: null,
      partitioningInfo: null,
      requirePartitionFilter: false,
      clusteringFields: [],
      metadataAdvisory: null,
      columns: [colA, colB],
      recommendedScope: {
        mode: "remote",
        sampling: { kind: "table_sample", percent: 10 },
        partitionFilter: null,
        approximate: true,
      },
      initialCostEstimate: {
        valid: true,
        totalBytesProcessed: 5_000_000_000,
        estimatedCostUsd: 0.03,
        error: null,
        requiredPartitionColumn: null,
        restrictedColumns: [],
      },
    };

    mockTauriApi.edaPreflight.mockResolvedValue(preflight);
    mockTauriApi.edaProfileColumns.mockResolvedValue([makeSummary("b")]);

    await useEdaStore.getState().openForTable("p", "d", "huge", "TABLE");

    expect(mockTauriApi.edaProfileColumns).not.toHaveBeenCalled();
    expect(useEdaStore.getState().autoRunSkippedReason).toContain("threshold");

    await useEdaStore.getState().profileSingleColumn("b");
    expect(mockTauriApi.edaProfileColumns).toHaveBeenCalledTimes(1);
    expect(mockTauriApi.edaProfileColumns.mock.calls[0]?.[0]?.columns).toEqual([
      colB,
    ]);
    expect(useEdaStore.getState().profiles.b).toBeDefined();

    // Profiling another single column keeps existing `b` summary intact
    mockTauriApi.edaProfileColumns.mockResolvedValue([makeSummary("a")]);
    await useEdaStore.getState().profileSingleColumn("a");
    expect(useEdaStore.getState().profiles.b).toBeDefined();
    expect(useEdaStore.getState().profiles.a).toBeDefined();
  });

  it("populates overview summary when clicking an unprofiled column drilldown", async () => {
    const colA = makeColumn("status");
    mockTauriApi.edaPreflight.mockResolvedValue({
      sourceLabel: "`p.d.small`",
      resourceType: "TABLE",
      canRunLocal: false,
      canRunRemote: true,
      isLocalComplete: false,
      loadedRows: null,
      estimatedRows: 10,
      estimatedBytes: null,
      location: "US",
      partitionField: null,
      partitionFieldType: null,
      partitioningInfo: null,
      requirePartitionFilter: false,
      clusteringFields: [],
      metadataAdvisory: null,
      columns: [colA],
      recommendedScope: {
        mode: "remote",
        sampling: { kind: "full" },
        partitionFilter: null,
        approximate: true,
      },
      initialCostEstimate: null,
    } satisfies EdaPreflightResponse);

    const drill: ColumnDrilldownResult = {
      columnPath: "status",
      dataType: "STRING",
      mode: "NULLABLE",
      summary: makeSummary("status"),
      histogram: [],
      topValues: [{ value: "a", count: 5, pct: 55.5 }],
      otherCount: 4,
      timeSeries: [],
      timeGranularity: null,
      unnested: false,
      bytesProcessed: 1024,
      estimatedCostUsd: 0.0001,
      elapsedMs: 120,
    };
    mockTauriApi.edaProfileColumnDrilldown.mockResolvedValue(drill);

    await useEdaStore.getState().openForTable("p", "d", "small", "TABLE");
    expect(useEdaStore.getState().profiles.status).toBeUndefined();

    await useEdaStore.getState().openColumnDrilldown("status", false);
    expect(useEdaStore.getState().drilldownResult).toEqual(drill);
    expect(useEdaStore.getState().profiles.status).toEqual(drill.summary);
  });

  it("ejects SQL to a new tab and closes EDA workspace", async () => {
    mockTauriApi.edaPreflight.mockResolvedValue({
      sourceLabel: "`p.d.t`",
      resourceType: "TABLE",
      canRunLocal: false,
      canRunRemote: true,
      isLocalComplete: false,
      loadedRows: null,
      estimatedRows: 10,
      estimatedBytes: null,
      location: "US",
      partitionField: null,
      partitionFieldType: null,
      partitioningInfo: null,
      requirePartitionFilter: false,
      clusteringFields: [],
      metadataAdvisory: null,
      columns: [makeColumn("x")],
      recommendedScope: {
        mode: "remote",
        sampling: { kind: "full" },
        partitionFilter: null,
        approximate: true,
      },
      initialCostEstimate: null,
    });
    mockTauriApi.edaBuildSql.mockResolvedValue("SELECT * FROM `p.d.t`;");

    await useEdaStore.getState().openForTable("p", "d", "t");
    await useEdaStore.getState().ejectToSql({ kind: "filtered_data" });

    expect(mockTauriApi.edaBuildSql).toHaveBeenCalledTimes(1);
    expect(mockCreateTab).toHaveBeenCalledWith(
      "SELECT * FROM `p.d.t`;",
      "EDA: t"
    );
    expect(useEdaStore.getState().open).toBe(false);
  });

  it("marks resultEvicted only for matching active query_result", async () => {
    mockTauriApi.edaPreflight.mockResolvedValue({
      sourceLabel: "Query 1",
      resourceType: "QUERY_RESULT",
      canRunLocal: true,
      canRunRemote: false,
      isLocalComplete: true,
      loadedRows: 0,
      estimatedRows: 0,
      estimatedBytes: 0,
      location: "US",
      partitionField: null,
      partitionFieldType: null,
      partitioningInfo: null,
      requirePartitionFilter: false,
      clusteringFields: [],
      metadataAdvisory: null,
      columns: [],
      recommendedScope: {
        mode: "local",
        sampling: { kind: "full" },
        partitionFilter: null,
        approximate: false,
      },
      initialCostEstimate: null,
    });

    await useEdaStore.getState().openForResult({ resultId: "res_active" });
    useEdaStore.getState().handleResultTabClosed(["res_other"]);
    expect(useEdaStore.getState().resultEvicted).toBe(false);

    useEdaStore.getState().handleResultTabClosed(["res_active"]);
    expect(useEdaStore.getState().resultEvicted).toBe(true);
  });

  it("supports interactive filtering on local vs remote mode and group-by / preview flows", async () => {
    const colCat = makeColumn("category", "STRING");
    const colAmt = makeColumn("amount", "NUMERIC");

    mockTauriApi.edaPreflight.mockResolvedValue({
      sourceLabel: "Local Res",
      resourceType: "QUERY_RESULT",
      canRunLocal: true,
      canRunRemote: true,
      isLocalComplete: true,
      loadedRows: 4,
      estimatedRows: 4,
      estimatedBytes: 0,
      location: "US",
      partitionField: null,
      partitionFieldType: null,
      partitioningInfo: null,
      requirePartitionFilter: false,
      clusteringFields: [],
      metadataAdvisory: null,
      columns: [colCat, colAmt],
      recommendedScope: {
        mode: "local",
        sampling: { kind: "full" },
        partitionFilter: null,
        approximate: false,
      },
      initialCostEstimate: null,
    });
    mockTauriApi.edaProfileColumns.mockResolvedValue([
      makeSummary("category"),
      makeSummary("amount"),
    ]);
    mockTauriApi.edaRunGroupBy.mockResolvedValue({
      columns: [
        { name: "category", fieldType: "STRING", mode: "NULLABLE", fields: [] },
        { name: "row_count", fieldType: "INT64", mode: "NULLABLE", fields: [] },
      ],
      rows: [["A", 2]],
      totalGroups: 1,
      truncated: false,
      sql: "-- local",
      bytesProcessed: 0,
      estimatedCostUsd: 0,
      elapsedMs: 1,
    });
    mockTauriApi.edaPreviewRows.mockResolvedValue({
      columns: [{ name: "category", fieldType: "STRING", mode: "NULLABLE", fields: [] }],
      rows: [["A"]],
      totalMatching: 1,
      truncated: false,
      bytesProcessed: 0,
      estimatedCostUsd: 0,
      elapsedMs: 1,
    });
    mockTauriApi.edaEstimateCost.mockResolvedValue({
      valid: true,
      totalBytesProcessed: 1234,
      estimatedCostUsd: 0,
      error: null,
      requiredPartitionColumn: null,
      restrictedColumns: [],
    });
    mockTauriApi.edaEstimateGroupByCost.mockResolvedValue({
      valid: true,
      totalBytesProcessed: 1234,
      estimatedCostUsd: 0,
      error: null,
      requiredPartitionColumn: null,
      restrictedColumns: [],
    });

    await useEdaStore.getState().openForResult({ resultId: "res_loc" });
    mockTauriApi.edaProfileColumns.mockClear();

    // Local addFilter re-profiles immediately without duplicate entries
    useEdaStore.getState().addFilter({
      column: "category",
      fieldType: "STRING",
      op: "eq",
      values: ["A"],
    });
    useEdaStore.getState().addFilter({
      column: "category",
      fieldType: "STRING",
      op: "eq",
      values: ["A"],
    });
    expect(useEdaStore.getState().filters).toHaveLength(1);
    expect(mockTauriApi.edaProfileColumns).toHaveBeenCalledTimes(1);

    // Local group-by builder auto-runs when dimensions/metrics change
    useEdaStore.getState().addGroupByDimension(colCat);
    useEdaStore.getState().addGroupByMetric(colAmt, "sum");
    await Promise.resolve();
    expect(useEdaStore.getState().groupByDimensions).toHaveLength(1);
    expect(useEdaStore.getState().groupByMetrics).toHaveLength(2);
    expect(mockTauriApi.edaRunGroupBy).toHaveBeenCalled();

    // Preview loading works cleanly
    await useEdaStore.getState().loadPreview(50);
    expect(useEdaStore.getState().previewResult?.rows).toEqual([["A"]]);

    // Switching to Remote sets filtersDirty on filter changes rather than auto-running profile
    useEdaStore.getState().switchToRemote();
    mockTauriApi.edaProfileColumns.mockClear();
    useEdaStore.getState().clearFilters();
    expect(useEdaStore.getState().filtersDirty).toBe(true);
    expect(mockTauriApi.edaProfileColumns).not.toHaveBeenCalled();
  });
});
