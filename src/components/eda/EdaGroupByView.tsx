import {
  ArrowDownUp,
  Code2,
  DollarSign,
  GripVertical,
  Loader2,
  Play,
  Plus,
  Search,
  Square,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { formatEdaNumber } from "../../lib/eda-helpers";
import { formatBytes, formatCostUsd, formatDurationMs } from "../../lib/format";
import { useEdaStore } from "../../store/useEdaStore";
import type { EdaAggFunc, EdaColumnDescriptor } from "../../types/ipc";
import { GroupByChart } from "./charts/EdaCharts";

const DRAG_MIME = "application/x-betterquery-eda-col";

const AGG_FUNCS: { func: EdaAggFunc; label: string }[] = [
  { func: "count_rows", label: "COUNT(*)" },
  { func: "count_non_null", label: "COUNT" },
  { func: "count_distinct", label: "DISTINCT" },
  { func: "sum", label: "SUM" },
  { func: "avg", label: "AVG" },
  { func: "min", label: "MIN" },
  { func: "max", label: "MAX" },
];

const TIME_GRAINS: { value: string; label: string }[] = [
  { value: "", label: "Exact value" },
  { value: "HOUR", label: "Hour" },
  { value: "DAY", label: "Day" },
  { value: "WEEK", label: "Week" },
  { value: "MONTH", label: "Month" },
  { value: "YEAR", label: "Year" },
];

function isTemporalType(dt: string): boolean {
  const upper = dt.toUpperCase();
  return upper === "DATE" || upper === "DATETIME" || upper === "TIMESTAMP";
}

function formatCell(val: unknown): string {
  if (val === null || val === undefined) return "NULL";
  if (typeof val === "number") return formatEdaNumber(val, 4);
  if (typeof val === "boolean") return val ? "true" : "false";
  if (typeof val === "string") return val;
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

export function EdaGroupByView() {
  const {
    preflight,
    scope,
    groupByDimensions,
    groupByMetrics,
    groupByOrderByAlias,
    groupByOrderDesc,
    groupByLimit,
    groupByCostEstimate,
    groupByEstimatingCost,
    groupByResult,
    groupByLoading,
    groupByError,
    addGroupByDimension,
    removeGroupByDimension,
    setGroupByDimensionGrain,
    addGroupByMetric,
    updateGroupByMetric,
    removeGroupByMetric,
    setGroupBySort,
    setGroupByLimit,
    runGroupBy,
    cancelInFlight,
    addFilter,
    ejectToSql,
  } = useEdaStore();

  const [paletteSearch, setPaletteSearch] = useState("");
  const [dragOverZone, setDragOverZone] = useState<"dim" | "metric" | null>(
    null
  );

  const columns = useMemo(() => {
    const q = paletteSearch.trim().toLowerCase();
    return (preflight?.columns ?? []).filter((c) => {
      if (c.isRestricted) return false;
      if (!q) return true;
      return (
        c.columnPath.toLowerCase().includes(q) ||
        c.dataType.toLowerCase().includes(q)
      );
    });
  }, [preflight, paletteSearch]);

  const sortOptions = useMemo(() => {
    const dimAliases = groupByDimensions.map((d) => {
      const leaf = d.columnPath.split(".").pop() ?? d.columnPath;
      return d.timeGrain ? `${leaf}_${d.timeGrain.toLowerCase()}` : leaf;
    });
    return [...dimAliases, ...groupByMetrics.map((m) => m.alias)];
  }, [groupByDimensions, groupByMetrics]);

  const readDroppedColumn = (
    e: React.DragEvent
  ): EdaColumnDescriptor | null => {
    const raw =
      e.dataTransfer.getData(DRAG_MIME) || e.dataTransfer.getData("text/plain");
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as { columnPath?: string };
      const targetPath = parsed.columnPath ?? raw;
      return (
        preflight?.columns.find((c) => c.columnPath === targetPath) ?? null
      );
    } catch {
      return preflight?.columns.find((c) => c.columnPath === raw) ?? null;
    }
  };

  const isLocal = scope?.mode === "local";

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* Left Column Palette */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-zinc-800 bg-zinc-950/90">
        <div className="border-b border-zinc-800 p-2.5">
          <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-zinc-300">
            <span>Columns</span>
            <span className="text-zinc-500">Drag or click +</span>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={paletteSearch}
              onChange={(e) => setPaletteSearch(e.target.value)}
              placeholder="Search columns..."
              className="w-full rounded border border-zinc-800 bg-zinc-900 py-1 pr-2 pl-7 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-sky-500"
            />
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
          {columns.map((col) => (
            <div
              key={col.columnPath}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "copy";
                e.dataTransfer.setData(
                  DRAG_MIME,
                  JSON.stringify({ columnPath: col.columnPath })
                );
                e.dataTransfer.setData("text/plain", col.columnPath);
              }}
              className="group flex items-center justify-between gap-1.5 rounded border border-zinc-800/80 bg-zinc-900/50 px-2 py-1.5 text-xs hover:border-zinc-700 hover:bg-zinc-900"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <GripVertical className="h-3 w-3 shrink-0 cursor-grab text-zinc-600 group-hover:text-zinc-400" />
                <div className="min-w-0">
                  <div
                    className="truncate font-mono-code text-[11px] text-zinc-200"
                    title={col.columnPath}
                  >
                    {col.columnPath}
                  </div>
                  <div className="font-mono-code text-[10px] text-zinc-500">
                    {col.dataType}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => addGroupByDimension(col)}
                  title="Add as GROUP BY dimension"
                  className="rounded border border-zinc-700 bg-zinc-950 px-1.5 py-0.5 text-[10px] text-sky-300 hover:border-sky-500/60"
                >
                  +Dim
                </button>
                <button
                  type="button"
                  onClick={() => addGroupByMetric(col)}
                  title="Add as metric aggregation"
                  className="rounded border border-zinc-700 bg-zinc-950 px-1.5 py-0.5 text-[10px] text-violet-300 hover:border-violet-500/60"
                >
                  +Agg
                </button>
              </div>
            </div>
          ))}
        </div>
      </aside>

      {/* Right Drop Zones + Controls + Results */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Drop Zones & Execution Controls */}
        <div className="shrink-0 space-y-2 border-b border-zinc-800 bg-zinc-950 p-3">
          <div className="grid gap-2 md:grid-cols-2">
            {/* Dimensions Drop Zone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "copy";
                setDragOverZone("dim");
              }}
              onDragLeave={() => setDragOverZone((z) => (z === "dim" ? null : z))}
              onDrop={(e) => {
                e.preventDefault();
                setDragOverZone(null);
                const col = readDroppedColumn(e);
                if (col) addGroupByDimension(col);
              }}
              className={`rounded-lg border p-2 transition ${
                dragOverZone === "dim"
                  ? "border-sky-400 bg-sky-500/10"
                  : "border-zinc-800 bg-zinc-900/50"
              }`}
            >
              <div className="mb-1.5 flex items-center justify-between text-[11px] text-zinc-400">
                <span className="font-medium text-zinc-200">
                  Group By Dimensions ({groupByDimensions.length}/4)
                </span>
                <span>Drop columns here</span>
              </div>
              {groupByDimensions.length === 0 ? (
                <div className="py-1 text-[11px] text-zinc-500">
                  No dimensions — computes global summary across filtered rows.
                </div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {groupByDimensions.map((dim) => (
                    <span
                      key={dim.columnPath}
                      className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-[11px] text-sky-200"
                    >
                      <span className="font-mono-code">{dim.columnPath}</span>
                      {isTemporalType(dim.dataType) && (
                        <select
                          value={dim.timeGrain ?? ""}
                          onChange={(e) =>
                            setGroupByDimensionGrain(
                              dim.columnPath,
                              e.target.value || null
                            )
                          }
                          aria-label={`Time grain for ${dim.columnPath}`}
                          className="rounded border border-sky-500/30 bg-zinc-950 px-1 py-0 text-[10px] text-sky-200 outline-none"
                        >
                          {TIME_GRAINS.map((g) => (
                            <option key={g.value} value={g.value}>
                              {g.label}
                            </option>
                          ))}
                        </select>
                      )}
                      <button
                        type="button"
                        onClick={() => removeGroupByDimension(dim.columnPath)}
                        className="rounded p-0.5 text-sky-300 hover:bg-sky-500/20 hover:text-white"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Metrics Drop Zone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "copy";
                setDragOverZone("metric");
              }}
              onDragLeave={() =>
                setDragOverZone((z) => (z === "metric" ? null : z))
              }
              onDrop={(e) => {
                e.preventDefault();
                setDragOverZone(null);
                const col = readDroppedColumn(e);
                if (col) addGroupByMetric(col);
              }}
              className={`rounded-lg border p-2 transition ${
                dragOverZone === "metric"
                  ? "border-violet-400 bg-violet-500/10"
                  : "border-zinc-800 bg-zinc-900/50"
              }`}
            >
              <div className="mb-1.5 flex items-center justify-between text-[11px] text-zinc-400">
                <span className="font-medium text-zinc-200">
                  Metrics ({groupByMetrics.length})
                </span>
                <button
                  type="button"
                  onClick={() => addGroupByMetric(null, "count_rows")}
                  className="inline-flex items-center gap-0.5 rounded border border-zinc-700 bg-zinc-950 px-1.5 py-0.5 text-[10px] text-zinc-300 hover:border-violet-500/60"
                >
                  <Plus className="h-2.5 w-2.5" />
                  <span>COUNT(*)</span>
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {groupByMetrics.map((m) => (
                  <span
                    key={m.id}
                    className="inline-flex items-center gap-1 rounded border border-violet-500/40 bg-violet-500/10 px-2 py-0.5 text-[11px] text-violet-200"
                  >
                    <select
                      value={m.func}
                      disabled={!m.columnPath && m.func === "count_rows"}
                      onChange={(e) =>
                        updateGroupByMetric(m.id, {
                          func: e.target.value as EdaAggFunc,
                        })
                      }
                      aria-label={`Aggregation function for ${m.alias}`}
                      className="rounded border border-violet-500/30 bg-zinc-950 px-1 py-0 text-[10px] text-violet-200 outline-none disabled:opacity-75"
                    >
                      {AGG_FUNCS.filter((a) =>
                        m.columnPath ? a.func !== "count_rows" : a.func === "count_rows"
                      ).map((a) => (
                        <option key={a.func} value={a.func}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                    <span className="font-mono-code">
                      {m.columnPath ? `(${m.columnPath})` : ""}
                    </span>
                    <button
                      type="button"
                      onClick={() => removeGroupByMetric(m.id)}
                      className="rounded p-0.5 text-violet-300 hover:bg-violet-500/20 hover:text-white"
                      title="Remove metric"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          </div>

          {/* Sort, Limit, Cost & Run Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
              <label className="flex items-center gap-1">
                <span>Order by:</span>
                <select
                  value={groupByOrderByAlias ?? ""}
                  onChange={(e) =>
                    setGroupBySort(e.target.value || null, groupByOrderDesc)
                  }
                  className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-1 text-[11px] text-zinc-200 outline-none"
                >
                  <option value="">Default (1st metric)</option>
                  {sortOptions.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                onClick={() => setGroupBySort(groupByOrderByAlias, !groupByOrderDesc)}
                className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800"
              >
                <ArrowDownUp className="h-3 w-3 text-zinc-400" />
                <span>{groupByOrderDesc ? "DESC" : "ASC"}</span>
              </button>

              <label className="flex items-center gap-1">
                <span>Limit:</span>
                <select
                  value={groupByLimit}
                  onChange={(e) => setGroupByLimit(Number(e.target.value))}
                  className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-1 text-[11px] text-zinc-200 outline-none"
                >
                  {[25, 50, 100, 250, 500].map((lim) => (
                    <option key={lim} value={lim}>
                      {lim}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {!isLocal && (
                <div
                  className={`flex items-center gap-1 rounded border px-2 py-1 text-[11px] ${
                    groupByCostEstimate && !groupByCostEstimate.valid
                      ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                      : "border-zinc-800 bg-zinc-900 text-zinc-300"
                  }`}
                >
                  {groupByEstimatingCost ? (
                    <Loader2 className="h-3 w-3 animate-spin text-sky-400" />
                  ) : (
                    <DollarSign className="h-3 w-3 text-emerald-400" />
                  )}
                  <span className="max-w-52 truncate tabular-nums">
                    {groupByCostEstimate && !groupByCostEstimate.valid
                      ? groupByCostEstimate.error ?? "Dry-run error"
                      : `Est. ${formatBytes(groupByCostEstimate?.totalBytesProcessed ?? null)} (${formatCostUsd(groupByCostEstimate?.estimatedCostUsd ?? null)})`}
                  </span>
                </div>
              )}

              {groupByLoading ? (
                <button
                  type="button"
                  onClick={() => void cancelInFlight()}
                  className="inline-flex items-center gap-1 rounded border border-red-500/40 bg-red-500/15 px-3 py-1 text-xs font-medium text-red-200 hover:bg-red-500/25"
                >
                  <Square className="h-3 w-3 fill-current" />
                  <span>Cancel</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={groupByMetrics.length === 0}
                  onClick={() => void runGroupBy()}
                  className="inline-flex items-center gap-1.5 rounded bg-sky-600 px-3 py-1 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-45"
                >
                  <Play className="h-3 w-3 fill-current" />
                  <span>Run Aggregation</span>
                </button>
              )}

              <button
                type="button"
                disabled={groupByMetrics.length === 0}
                onClick={() =>
                  void ejectToSql({
                    kind: "group_by",
                    request: {
                      dimensions: groupByDimensions,
                      metrics: groupByMetrics,
                      orderByAlias: groupByOrderByAlias,
                      orderDesc: groupByOrderDesc,
                      limit: groupByLimit,
                    },
                  })
                }
                title="Open this GROUP BY aggregation SQL in a new editor tab"
                className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:border-zinc-700 hover:bg-zinc-800"
              >
                <Code2 className="h-3.5 w-3.5 text-sky-400" />
                <span>Open SQL</span>
              </button>
            </div>
          </div>
        </div>

        {/* Scrollable Chart & Table Output */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          {groupByError && (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-200">
              {groupByError}
            </div>
          )}

          {!groupByResult && !groupByLoading && !groupByError && (
            <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-900/30 p-8 text-center text-xs text-zinc-400">
              Drag columns from the left palette into{" "}
              <strong className="text-zinc-200">Dimensions</strong> or{" "}
              <strong className="text-zinc-200">Metrics</strong>, then click{" "}
              <strong className="text-sky-300">Run Aggregation</strong>.
            </div>
          )}

          {groupByResult && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
                <span>
                  {groupByResult.rows.length.toLocaleString()} group(s) shown
                  {groupByResult.truncated
                    ? ` (truncated from ${groupByResult.totalGroups.toLocaleString()})`
                    : ""}
                </span>
                <span>
                  Elapsed: {formatDurationMs(groupByResult.elapsedMs)}
                  {groupByResult.bytesProcessed !== null
                    ? ` · Scanned: ${formatBytes(groupByResult.bytesProcessed)} (${formatCostUsd(groupByResult.estimatedCostUsd)})`
                    : ""}
                </span>
              </div>

              <GroupByChart
                dimensions={groupByDimensions}
                metrics={groupByMetrics}
                rows={groupByResult.rows}
                onClickDimension={(dim, rawVal) => {
                  if (dim.timeGrain) return; // exact filter applies on non-bucketed dim
                  addFilter({
                    column: dim.columnPath,
                    fieldType: dim.dataType,
                    op: "eq",
                    values: [rawVal],
                  });
                }}
              />

              <div className="overflow-x-auto rounded-lg border border-zinc-800">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 bg-zinc-900 text-[11px] text-zinc-300">
                    <tr>
                      {groupByResult.columns.map((col, idx) => (
                        <th
                          key={`${idx}-${col.name}`}
                          className="border-b border-zinc-800 px-3 py-2 font-mono-code font-semibold"
                        >
                          {col.name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/60">
                    {groupByResult.rows.map((row, rIdx) => (
                      <tr key={rIdx} className="hover:bg-zinc-900/60">
                        {row.map((cell, cIdx) => {
                          const dim =
                            cIdx < groupByDimensions.length
                              ? groupByDimensions[cIdx]
                              : null;
                          const canFilter =
                            Boolean(dim) &&
                            !dim?.timeGrain &&
                            cell !== null &&
                            cell !== undefined;
                          return (
                            <td
                              key={cIdx}
                              onClick={
                                canFilter && dim
                                  ? () =>
                                      addFilter({
                                        column: dim.columnPath,
                                        fieldType: dim.dataType,
                                        op: "eq",
                                        values: [String(cell)],
                                      })
                                  : undefined
                              }
                              title={
                                canFilter ? "Click to filter by this value" : undefined
                              }
                              className={`max-w-xs truncate px-3 py-1.5 font-mono-code text-[11px] ${
                                cell === null || cell === undefined
                                  ? "italic text-zinc-500"
                                  : canFilter
                                    ? "cursor-pointer text-sky-200 hover:underline"
                                    : "text-zinc-200"
                              }`}
                            >
                              {formatCell(cell)}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
