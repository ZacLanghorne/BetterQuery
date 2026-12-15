import { describe, expect, it } from "vitest";
import type {
  ColumnProfileSummary,
  EdaColumnDescriptor,
  EdaCostEstimate,
  EdaPreflightResponse,
} from "../types/ipc";
import {
  alertSeverityRank,
  buildDefaultMetricAlias,
  chooseGroupByChartKind,
  classifyEdaColumnGroup,
  filterEdaColumns,
  formatEdaFilterChip,
  formatEdaNumber,
  formatEdaPercent,
  shouldAutoRunRemoteProfile,
} from "./eda-helpers";

function makeCol(
  columnPath: string,
  dataType: string,
  mode = "NULLABLE",
  description: string | null = null
): EdaColumnDescriptor {
  return {
    columnPath,
    displayName: columnPath,
    dataType,
    mode,
    description,
    isPartitionColumn: false,
    partitionKind: null,
    clusterOrder: null,
    isRestricted: false,
    isNestedLeaf: columnPath.includes("."),
    arrayElementType: mode === "REPEATED" ? dataType : null,
  };
}

function makeSummary(
  columnPath: string,
  hasAlert = false
): ColumnProfileSummary {
  return {
    columnPath,
    dataType: "STRING",
    mode: "NULLABLE",
    totalRows: 100,
    nonNullCount: 90,
    nullCount: 10,
    nullPct: 10,
    distinctCount: 5,
    distinctIsApprox: false,
    duplicateCount: 85,
    minStr: null,
    maxStr: null,
    mean: null,
    stdDev: null,
    p5: null,
    p25: null,
    median: null,
    p75: null,
    p95: null,
    zeroCount: null,
    negativeCount: null,
    emptyStringCount: null,
    whitespaceCount: null,
    minLen: null,
    avgLen: null,
    maxLen: null,
    trueCount: null,
    falseCount: null,
    arrayEmptyCount: null,
    arrayLenMin: null,
    arrayLenAvg: null,
    arrayLenMedian: null,
    arrayLenMax: null,
    topValues: [],
    miniBins: [],
    alerts: hasAlert
      ? [
          {
            kind: "high_null",
            severity: "warning",
            label: "High NULLs",
            detail: "50% null",
            count: 50,
            pct: 50,
          },
        ]
      : [],
    error: null,
    isRestricted: false,
  };
}

function makePreflight(
  overrides: Partial<EdaPreflightResponse> = {}
): EdaPreflightResponse {
  return {
    sourceLabel: "`p.d.t`",
    resourceType: "TABLE",
    canRunLocal: false,
    canRunRemote: true,
    isLocalComplete: true,
    loadedRows: null,
    estimatedRows: 1000,
    estimatedBytes: 500_000,
    location: "US",
    partitionField: null,
    partitionFieldType: null,
    partitioningInfo: null,
    requirePartitionFilter: false,
    clusteringFields: [],
    metadataAdvisory: null,
    columns: [],
    recommendedScope: {
      mode: "remote",
      sampling: { kind: "full" },
      partitionFilter: null,
      approximate: true,
    },
    initialCostEstimate: null,
    ...overrides,
  };
}

describe("shouldAutoRunRemoteProfile", () => {
  const oneGiB = 1_073_741_824;

  it("auto-runs unconditionally in local mode", () => {
    const pre = makePreflight({
      canRunLocal: true,
      recommendedScope: {
        mode: "local",
        sampling: { kind: "full" },
        partitionFilter: null,
        approximate: false,
      },
    });
    expect(shouldAutoRunRemoteProfile(pre, null, 0)).toEqual({ autoRun: true });
  });

  it("blocks auto-run when a partition filter is required and missing", () => {
    const pre = makePreflight({
      requirePartitionFilter: true,
      partitionField: "event_date",
    });
    const res = shouldAutoRunRemoteProfile(pre, null, oneGiB);
    expect(res.autoRun).toBe(false);
    expect(res.reason).toContain("Partition filter required");
  });

  it("allows auto-run when required partition filter is supplied and size fits threshold", () => {
    const pre = makePreflight({
      requirePartitionFilter: true,
      partitionField: "event_date",
      recommendedScope: {
        mode: "remote",
        sampling: { kind: "full" },
        partitionFilter: {
          column: "event_date",
          fieldType: "DATE",
          start: "2026-01-01",
          end: null,
        },
        approximate: true,
      },
    });
    const est: EdaCostEstimate = {
      valid: true,
      totalBytesProcessed: 50_000_000,
      estimatedCostUsd: 0.0003,
      error: null,
      requiredPartitionColumn: null,
      restrictedColumns: [],
    };
    expect(shouldAutoRunRemoteProfile(pre, est, oneGiB)).toEqual({
      autoRun: true,
    });
  });

  it("blocks auto-run when threshold is 0 or scan exceeds threshold", () => {
    const pre = makePreflight({ estimatedBytes: 500_000 });
    expect(shouldAutoRunRemoteProfile(pre, null, 0).autoRun).toBe(false);

    const bigEst: EdaCostEstimate = {
      valid: true,
      totalBytesProcessed: oneGiB * 2,
      estimatedCostUsd: 0.012,
      error: null,
      requiredPartitionColumn: null,
      restrictedColumns: [],
    };
    const over = shouldAutoRunRemoteProfile(pre, bigEst, oneGiB);
    expect(over.autoRun).toBe(false);
    expect(over.reason).toContain("threshold");
  });

  it("blocks auto-run when estimated bytes are unknown", () => {
    const pre = makePreflight({ estimatedBytes: null });
    expect(shouldAutoRunRemoteProfile(pre, null, oneGiB).autoRun).toBe(false);
  });
});

describe("classifyEdaColumnGroup & filterEdaColumns", () => {
  const cols = [
    makeCol("amount", "NUMERIC"),
    makeCol("status", "STRING", "NULLABLE", "Order lifecycle status"),
    makeCol("created_at", "TIMESTAMP"),
    makeCol("is_active", "BOOL"),
    makeCol("tags", "STRING", "REPEATED"),
    makeCol("location", "GEOGRAPHY"),
  ];

  it("classifies BigQuery types into UI groups cleanly", () => {
    expect(cols.map(classifyEdaColumnGroup)).toEqual([
      "numeric",
      "string",
      "temporal",
      "boolean",
      "array",
      "other",
    ]);
  });

  it("filters by search, typeGroup, alerts, profiled, and selected", () => {
    const profiles: Record<string, ColumnProfileSummary> = {
      status: makeSummary("status", true),
      amount: makeSummary("amount", false),
    };

    expect(
      filterEdaColumns(cols, profiles, {
        search: "lifecycle",
        typeGroup: "all",
        onlyAlerts: false,
        onlyProfiled: false,
      }).map((c) => c.columnPath)
    ).toEqual(["status"]);

    expect(
      filterEdaColumns(cols, profiles, {
        search: "",
        typeGroup: "all",
        onlyAlerts: true,
        onlyProfiled: false,
      }).map((c) => c.columnPath)
    ).toEqual(["status"]);

    expect(
      filterEdaColumns(cols, profiles, {
        search: "",
        typeGroup: "numeric",
        onlyAlerts: false,
        onlyProfiled: true,
        onlySelected: true,
        selectedPaths: new Set(["amount"]),
      }).map((c) => c.columnPath)
    ).toEqual(["amount"]);
  });
});

describe("formatting and severity helpers", () => {
  it("formats numbers, percentages, and severity ranks accurately", () => {
    expect(formatEdaNumber(null)).toBe("—");
    expect(formatEdaNumber(12345)).toBe("12,345");
    expect(formatEdaNumber(3.14159, 2)).toBe("3.14");

    expect(formatEdaPercent(null)).toBe("—");
    expect(formatEdaPercent(0)).toBe("0%");
    expect(formatEdaPercent(0.04)).toBe("<0.1%");
    expect(formatEdaPercent(12.34)).toBe("12.3%");

    expect(alertSeverityRank("error")).toBe(3);
    expect(alertSeverityRank("warn")).toBe(2);
    expect(alertSeverityRank("warning")).toBe(2);
    expect(alertSeverityRank("info")).toBe(1);
  });
});

describe("Milestone 2 helpers (filters, group-by aliases & chart selection)", () => {
  it("formats EDA filter chips for all operator shapes", () => {
    expect(
      formatEdaFilterChip({
        id: "1",
        column: "country",
        fieldType: "STRING",
        op: "eq",
        values: ["US"],
      })
    ).toBe("country = US");

    expect(
      formatEdaFilterChip({
        id: "2",
        column: "amount",
        fieldType: "NUMERIC",
        op: "range",
        values: [],
        min: "10",
        max: "50",
      })
    ).toBe("amount ∈ [10, 50]");

    expect(
      formatEdaFilterChip({
        id: "3",
        column: "email",
        fieldType: "STRING",
        op: "is_null",
        values: [],
      })
    ).toBe("email IS NULL");
  });

  it("builds clean default metric aliases", () => {
    expect(buildDefaultMetricAlias("count_rows")).toBe("row_count");
    expect(buildDefaultMetricAlias("sum", "meta.amount")).toBe("sum_amount");
    expect(buildDefaultMetricAlias("count_distinct", "user_id")).toBe(
      "distinct_user_id"
    );
  });

  it("selects chart kind automatically based on dimensions and metrics", () => {
    const metric = [
      { id: "m1", func: "count_rows" as const, alias: "row_count" },
    ];
    expect(chooseGroupByChartKind([], metric, 10)).toBe("none");
    expect(
      chooseGroupByChartKind(
        [{ columnPath: "created_at", dataType: "TIMESTAMP", timeGrain: "DAY" }],
        metric,
        5
      )
    ).toBe("time_series");
    expect(
      chooseGroupByChartKind(
        [{ columnPath: "country", dataType: "STRING", timeGrain: null }],
        metric,
        5
      )
    ).toBe("bar");
    expect(
      chooseGroupByChartKind(
        [
          { columnPath: "country", dataType: "STRING", timeGrain: null },
          { columnPath: "tier", dataType: "STRING", timeGrain: null },
        ],
        metric,
        5
      )
    ).toBe("grouped_bar");
  });
});
