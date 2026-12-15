import type {
  ColumnProfileSummary,
  EdaAggFunc,
  EdaColumnDescriptor,
  EdaCostEstimate,
  EdaFilter,
  EdaGroupByDimension,
  EdaGroupByMetric,
  EdaPreflightResponse,
} from "../types/ipc";

export type EdaColumnTypeGroup =
  | "all"
  | "numeric"
  | "string"
  | "temporal"
  | "boolean"
  | "array"
  | "other";

export function shouldAutoRunRemoteProfile(
  preflight: EdaPreflightResponse,
  costEstimate: EdaCostEstimate | null,
  thresholdBytes: number
): { autoRun: boolean; reason?: string } {
  if (preflight.recommendedScope.mode === "local") {
    return { autoRun: true };
  }

  if (
    preflight.requirePartitionFilter &&
    !preflight.recommendedScope.partitionFilter?.start &&
    !preflight.recommendedScope.partitionFilter?.end
  ) {
    return {
      autoRun: false,
      reason: "Partition filter required before running remote profile",
    };
  }

  if (thresholdBytes <= 0) {
    return {
      autoRun: false,
      reason: "Auto-run disabled by settings threshold (0 B)",
    };
  }

  const estimatedBytes =
    costEstimate?.totalBytesProcessed ?? preflight.estimatedBytes ?? null;
  if (estimatedBytes === null || estimatedBytes === undefined) {
    return {
      autoRun: false,
      reason: "Estimated scan size unknown — review dry-run cost first",
    };
  }

  if (estimatedBytes <= thresholdBytes) {
    return { autoRun: true };
  }

  return {
    autoRun: false,
    reason: "Estimated scan exceeds auto-run threshold",
  };
}

export function classifyEdaColumnGroup(
  col: EdaColumnDescriptor
): Exclude<EdaColumnTypeGroup, "all"> {
  if (col.mode.toUpperCase() === "REPEATED") {
    return "array";
  }
  const dt = col.dataType.toUpperCase();
  if (
    dt === "INT64" ||
    dt === "INTEGER" ||
    dt === "FLOAT64" ||
    dt === "FLOAT" ||
    dt === "NUMERIC" ||
    dt === "BIGNUMERIC" ||
    dt === "DECIMAL" ||
    dt === "BIGDECIMAL"
  ) {
    return "numeric";
  }
  if (dt === "STRING" || dt === "BYTES" || dt === "JSON") {
    return "string";
  }
  if (
    dt === "DATE" ||
    dt === "DATETIME" ||
    dt === "TIMESTAMP" ||
    dt === "TIME"
  ) {
    return "temporal";
  }
  if (dt === "BOOL" || dt === "BOOLEAN") {
    return "boolean";
  }
  return "other";
}

export function filterEdaColumns(
  columns: EdaColumnDescriptor[],
  profiles: Record<string, ColumnProfileSummary>,
  opts: {
    search: string;
    typeGroup: EdaColumnTypeGroup;
    onlyAlerts: boolean;
    onlyProfiled: boolean;
    onlySelected?: boolean;
    selectedPaths?: Set<string>;
  }
): EdaColumnDescriptor[] {
  const query = opts.search.trim().toLowerCase();
  return columns.filter((col) => {
    if (query) {
      const matchesPath = col.columnPath.toLowerCase().includes(query);
      const matchesType = col.dataType.toLowerCase().includes(query);
      const matchesDesc = (col.description ?? "").toLowerCase().includes(query);
      if (!matchesPath && !matchesType && !matchesDesc) {
        return false;
      }
    }

    if (opts.typeGroup !== "all" && classifyEdaColumnGroup(col) !== opts.typeGroup) {
      return false;
    }

    const prof = profiles[col.columnPath];
    if (opts.onlyProfiled && !prof) {
      return false;
    }
    if (opts.onlyAlerts && (!prof || prof.alerts.length === 0)) {
      return false;
    }
    if (
      opts.onlySelected &&
      opts.selectedPaths &&
      !opts.selectedPaths.has(col.columnPath)
    ) {
      return false;
    }

    return true;
  });
}

export function formatEdaNumber(
  n: number | null | undefined,
  digits = 2
): string {
  if (n === null || n === undefined || !Number.isFinite(n)) {
    return "—";
  }
  if (Number.isInteger(n)) {
    return n.toLocaleString("en-US");
  }
  if (Math.abs(n) >= 1000) {
    return n.toLocaleString("en-US", { maximumFractionDigits: digits });
  }
  return n.toLocaleString("en-US", { maximumFractionDigits: digits });
}

export function formatEdaPercent(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) {
    return "—";
  }
  if (pct > 0 && pct < 0.1) {
    return "<0.1%";
  }
  if (pct >= 99.95 || pct === 0) {
    return `${Math.round(pct)}%`;
  }
  return `${pct.toFixed(1)}%`;
}

export function alertSeverityRank(severity: string): number {
  switch (severity.toLowerCase()) {
    case "error":
      return 3;
    case "warn":
    case "warning":
      return 2;
    case "info":
      return 1;
    default:
      return 0;
  }
}

export function formatEdaFilterChip(filter: EdaFilter): string {
  const col = filter.column;
  switch (filter.op) {
    case "is_null":
      return `${col} IS NULL`;
    case "is_not_null":
      return `${col} IS NOT NULL`;
    case "is_empty_string":
      return `${col} = ""`;
    case "has_whitespace":
      return `${col} has whitespace`;
    case "eq":
      return `${col} = ${filter.values[0] ?? ""}`;
    case "neq":
      return `${col} != ${filter.values[0] ?? ""}`;
    case "contains":
      return `${col} ~ "${filter.values[0] ?? ""}"`;
    case "in":
      return `${col} IN (${filter.values.slice(0, 3).join(", ")}${filter.values.length > 3 ? ", ..." : ""})`;
    case "not_in":
      return `${col} NOT IN (${filter.values.slice(0, 3).join(", ")}${filter.values.length > 3 ? ", ..." : ""})`;
    case "range": {
      const lo = filter.min?.trim() || "−∞";
      const hi = filter.max?.trim() || "+∞";
      return `${col} ∈ [${lo}, ${hi}]`;
    }
  }
}

export function buildDefaultMetricAlias(
  func: EdaAggFunc,
  columnPath?: string | null
): string {
  if (func === "count_rows") return "row_count";
  const leaf = (columnPath ?? "col")
    .split(".")
    .pop()
    ?.replace(/[^A-Za-z0-9_]/g, "_") || "col";
  const prefix =
    func === "count_non_null"
      ? "cnt"
      : func === "count_distinct"
        ? "distinct"
        : func;
  return `${prefix}_${leaf}`;
}

export function chooseGroupByChartKind(
  dimensions: EdaGroupByDimension[],
  metrics: EdaGroupByMetric[],
  rowCount: number
): "time_series" | "bar" | "grouped_bar" | "none" {
  if (dimensions.length === 0 || metrics.length === 0 || rowCount === 0) {
    return "none";
  }
  const firstDim = dimensions[0];
  const isTemporal = Boolean(
    firstDim.timeGrain ||
      ["DATE", "DATETIME", "TIMESTAMP"].includes(firstDim.dataType.toUpperCase())
  );
  if (dimensions.length === 1 && isTemporal) {
    return "time_series";
  }
  if (metrics.length > 1 || dimensions.length > 1) {
    return "grouped_bar";
  }
  return "bar";
}
