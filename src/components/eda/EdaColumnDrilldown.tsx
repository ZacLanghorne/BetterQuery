import {
  AlertTriangle,
  Code2,
  Layers,
  Loader2,
  ShieldAlert,
  X,
} from "lucide-react";
import { useEffect } from "react";
import { formatEdaNumber, formatEdaPercent } from "../../lib/eda-helpers";
import { formatBytes, formatCostUsd, formatDurationMs } from "../../lib/format";
import { useEdaStore } from "../../store/useEdaStore";
import {
  BoolProportionalBar,
  HistogramChart,
  HorizontalBarChart,
  TimeSeriesChart,
} from "./charts/EdaCharts";

export function EdaColumnDrilldown() {
  const {
    preflight,
    drilldownColumnPath,
    drilldownResult,
    drilldownLoading,
    drilldownError,
    drilldownUnnestArray,
    openColumnDrilldown,
    closeColumnDrilldown,
    addFilter,
    ejectToSql,
  } = useEdaStore();

  useEffect(() => {
    if (!drilldownColumnPath) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeColumnDrilldown();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drilldownColumnPath, closeColumnDrilldown]);

  if (!drilldownColumnPath) return null;

  const colDesc = preflight?.columns.find(
    (c) => c.columnPath === drilldownColumnPath
  );
  const summary = drilldownResult?.summary;
  const isRepeated =
    (colDesc?.mode ?? summary?.mode ?? "").toUpperCase() === "REPEATED";
  const isBool =
    summary?.trueCount !== null &&
    summary?.trueCount !== undefined &&
    summary?.falseCount !== null &&
    summary?.falseCount !== undefined;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/50 backdrop-blur-[1px]"
      onClick={closeColumnDrilldown}
    >
      <aside
        className="flex h-full w-full max-w-xl flex-col border-l border-zinc-800 bg-zinc-950 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-zinc-800 px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="truncate font-mono-code text-sm font-semibold text-zinc-100">
                {drilldownColumnPath}
              </h3>
              {(colDesc?.dataType ?? summary?.dataType) && (
                <span className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono-code text-[10px] text-sky-300 ring-1 ring-zinc-800">
                  {colDesc?.dataType ?? summary?.dataType}
                  {isRepeated ? "[]" : ""}
                </span>
              )}
              {drilldownResult?.unnested && (
                <span className="rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-medium text-violet-300">
                  Unnested Elements
                </span>
              )}
            </div>
            {colDesc?.description && (
              <p className="mt-1 text-xs text-zinc-400">{colDesc.description}</p>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={drilldownLoading || Boolean(colDesc?.isRestricted)}
              onClick={() =>
                void ejectToSql({
                  kind: "column_profile",
                  columnPath: drilldownColumnPath,
                })
              }
              title="Open full profiling SQL for this column in a new editor tab"
              className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-zinc-200 hover:border-zinc-700 hover:bg-zinc-800 disabled:opacity-45"
            >
              <Code2 className="h-3 w-3 text-sky-400" />
              <span>Open Profile SQL</span>
            </button>
            <button
              type="button"
              onClick={closeColumnDrilldown}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              aria-label="Close drilldown"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Array UNNEST toggle */}
        {isRepeated && !colDesc?.isRestricted && (
          <div className="flex items-center justify-between border-b border-zinc-800/80 bg-zinc-900/40 px-4 py-2 text-xs">
            <div className="flex items-center gap-1.5 text-zinc-300">
              <Layers className="h-3.5 w-3.5 text-violet-400" />
              <span>
                {drilldownUnnestArray
                  ? "Inspecting unnested array element values"
                  : "Inspecting per-row array length distribution"}
              </span>
            </div>
            <button
              type="button"
              disabled={drilldownLoading}
              onClick={() =>
                void openColumnDrilldown(
                  drilldownColumnPath,
                  !drilldownUnnestArray
                )
              }
              className="rounded border border-violet-500/40 bg-violet-500/15 px-2.5 py-1 text-[11px] font-medium text-violet-200 transition hover:bg-violet-500/25 disabled:opacity-50"
            >
              {drilldownUnnestArray ? "Show Array Lengths" : "Unnest Elements"}
            </button>
          </div>
        )}

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
          {drilldownLoading ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-xs text-zinc-400">
              <Loader2 className="h-5 w-5 animate-spin text-sky-400" />
              <span>Computing distribution for {drilldownColumnPath}...</span>
            </div>
          ) : drilldownError ? (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-200">
              {drilldownError}
            </div>
          ) : summary && drilldownResult ? (
            <>
              {/* Telemetry bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/50 px-3 py-2 text-[11px] text-zinc-400">
                <span>Elapsed: {formatDurationMs(drilldownResult.elapsedMs)}</span>
                {drilldownResult.bytesProcessed !== null && (
                  <span>
                    Scanned: {formatBytes(drilldownResult.bytesProcessed)} (
                    {formatCostUsd(drilldownResult.estimatedCostUsd)})
                  </span>
                )}
              </div>

              {/* Core counts grid */}
              <section className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <MetricTile
                  label={drilldownResult.unnested ? "Elements" : "Rows"}
                  value={summary.totalRows.toLocaleString()}
                />
                <MetricTile
                  label="Non-Null"
                  value={summary.nonNullCount.toLocaleString()}
                />
                <MetricTile
                  label="Nulls"
                  value={`${summary.nullCount.toLocaleString()} (${formatEdaPercent(summary.nullPct)})`}
                />
                <MetricTile
                  label={summary.distinctIsApprox ? "Approx Distinct" : "Distinct"}
                  value={
                    summary.distinctCount !== null
                      ? summary.distinctCount.toLocaleString()
                      : "—"
                  }
                />
              </section>

              {/* Numeric / String / Array metric tables */}
              {(summary.mean !== null ||
                summary.median !== null ||
                summary.minStr !== null) && (
                <section className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3">
                  <h4 className="mb-2 text-xs font-semibold text-zinc-200">
                    Summary Statistics
                  </h4>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                    {summary.minStr !== null && (
                      <StatRow label="Min" value={summary.minStr} />
                    )}
                    {summary.maxStr !== null && (
                      <StatRow label="Max" value={summary.maxStr} />
                    )}
                    {summary.mean !== null && (
                      <StatRow
                        label="Mean"
                        value={formatEdaNumber(summary.mean, 4)}
                      />
                    )}
                    {summary.stdDev !== null && (
                      <StatRow
                        label="Std Dev"
                        value={formatEdaNumber(summary.stdDev, 4)}
                      />
                    )}
                    {summary.p5 !== null && (
                      <StatRow label="P5" value={formatEdaNumber(summary.p5, 4)} />
                    )}
                    {summary.p25 !== null && (
                      <StatRow label="P25" value={formatEdaNumber(summary.p25, 4)} />
                    )}
                    {summary.median !== null && (
                      <StatRow
                        label="Median (P50)"
                        value={formatEdaNumber(summary.median, 4)}
                      />
                    )}
                    {summary.p75 !== null && (
                      <StatRow label="P75" value={formatEdaNumber(summary.p75, 4)} />
                    )}
                    {summary.p95 !== null && (
                      <StatRow label="P95" value={formatEdaNumber(summary.p95, 4)} />
                    )}
                    {summary.zeroCount !== null && (
                      <StatRow
                        label="Zeros"
                        value={summary.zeroCount.toLocaleString()}
                      />
                    )}
                    {summary.negativeCount !== null && (
                      <StatRow
                        label="Negatives"
                        value={summary.negativeCount.toLocaleString()}
                      />
                    )}
                    {summary.emptyStringCount !== null && (
                      <StatRow
                        label="Empty strings"
                        value={summary.emptyStringCount.toLocaleString()}
                      />
                    )}
                    {summary.whitespaceCount !== null && (
                      <StatRow
                        label="Whitespace-padded"
                        value={summary.whitespaceCount.toLocaleString()}
                      />
                    )}
                    {summary.minLen !== null && (
                      <StatRow
                        label="Len (min / avg / max)"
                        value={`${summary.minLen} / ${formatEdaNumber(summary.avgLen, 1)} / ${summary.maxLen ?? "—"}`}
                      />
                    )}
                    {summary.arrayEmptyCount !== null && (
                      <StatRow
                        label="Empty arrays"
                        value={summary.arrayEmptyCount.toLocaleString()}
                      />
                    )}
                    {summary.arrayLenMin !== null && (
                      <StatRow
                        label="Array len (min / med / max)"
                        value={`${summary.arrayLenMin} / ${formatEdaNumber(summary.arrayLenMedian, 1)} / ${summary.arrayLenMax ?? "—"}`}
                      />
                    )}
                  </div>
                </section>
              )}

              {/* Boolean Breakdown */}
              {isBool && (
                <section className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3">
                  <h4 className="mb-2 text-xs font-semibold text-zinc-200">
                    Boolean Split
                  </h4>
                  <BoolProportionalBar
                    trueCount={summary.trueCount ?? 0}
                    falseCount={summary.falseCount ?? 0}
                    nullCount={summary.nullCount}
                    onSelectValue={(v) => {
                      addFilter(
                        v === "null"
                          ? {
                              column: drilldownColumnPath,
                              fieldType: colDesc?.dataType ?? summary.dataType,
                              op: "is_null",
                              values: [],
                            }
                          : {
                              column: drilldownColumnPath,
                              fieldType: colDesc?.dataType ?? summary.dataType,
                              op: "eq",
                              values: [v],
                            }
                      );
                    }}
                  />
                </section>
              )}

              {/* Histogram */}
              {drilldownResult.histogram.length > 0 && (
                <section className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3">
                  <HistogramChart
                    bins={drilldownResult.histogram}
                    onSelectBin={(bin) =>
                      addFilter({
                        column: drilldownColumnPath,
                        fieldType: colDesc?.dataType ?? summary.dataType,
                        op: "range",
                        values: [],
                        min: String(bin.low),
                        max: String(bin.high),
                      })
                    }
                  />
                </section>
              )}

              {/* Time Series */}
              {drilldownResult.timeSeries.length > 0 && (
                <section className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3">
                  <TimeSeriesChart
                    series={drilldownResult.timeSeries}
                    granularity={drilldownResult.timeGranularity}
                  />
                </section>
              )}

              {/* Top Categories */}
              {(drilldownResult.topValues.length > 0 ||
                drilldownResult.otherCount > 0) && (
                <section className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3">
                  <h4 className="mb-2 text-xs font-semibold text-zinc-200">
                    Top Values
                  </h4>
                  <HorizontalBarChart
                    items={drilldownResult.topValues}
                    otherCount={drilldownResult.otherCount}
                    totalNonNull={summary.nonNullCount}
                    onSelectCategory={
                      drilldownResult.unnested
                        ? undefined
                        : (val) =>
                            addFilter(
                              val === ""
                                ? {
                                    column: drilldownColumnPath,
                                    fieldType:
                                      colDesc?.dataType ?? summary.dataType,
                                    op: "is_empty_string",
                                    values: [],
                                  }
                                : {
                                    column: drilldownColumnPath,
                                    fieldType:
                                      colDesc?.dataType ?? summary.dataType,
                                    op: "eq",
                                    values: [val],
                                  }
                            )
                    }
                  />
                </section>
              )}

              {/* Quality Alerts */}
              {summary.alerts.length > 0 && (
                <section className="space-y-2">
                  <h4 className="text-xs font-semibold text-zinc-200">
                    Data Quality Alerts
                  </h4>
                  {summary.alerts.map((alert) => (
                    <div
                      key={alert.kind}
                      className="flex items-start justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/50 p-2.5 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 font-medium text-zinc-100">
                          {alert.severity === "error" ? (
                            <ShieldAlert className="h-3.5 w-3.5 text-red-400" />
                          ) : (
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                          )}
                          <span>{alert.label}</span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-zinc-400">
                          {alert.detail}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {(alert.kind === "all_null" ||
                          alert.kind === "high_null" ||
                          alert.kind === "empty_strings" ||
                          alert.kind === "whitespace_padding") && (
                          <button
                            type="button"
                            onClick={() => {
                              const op =
                                alert.kind === "empty_strings"
                                  ? "is_empty_string"
                                  : alert.kind === "whitespace_padding"
                                    ? "has_whitespace"
                                    : "is_null";
                              addFilter({
                                column: drilldownColumnPath,
                                fieldType:
                                  colDesc?.dataType ?? summary.dataType,
                                op,
                                values: [],
                              });
                            }}
                            className="rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-[10px] font-medium text-amber-300 hover:border-amber-500/60"
                          >
                            Filter
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            void ejectToSql({
                              kind: "anomaly_rows",
                              columnPath: drilldownColumnPath,
                              anomalyKind: alert.kind,
                            })
                          }
                          className="rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-[10px] font-medium text-sky-300 hover:border-sky-500/60"
                        >
                          Investigate in SQL
                        </button>
                      </div>
                    </div>
                  ))}
                </section>
              )}
            </>
          ) : null}
        </div>
      </aside>
    </div>
  );
}

function MetricTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 px-2.5 py-2">
      <div className="text-[10px] text-zinc-400">{label}</div>
      <div className="mt-0.5 truncate font-mono-code text-xs font-semibold text-zinc-100">
        {value}
      </div>
    </div>
  );
}

function StatRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-2 border-b border-zinc-800/50 pb-1">
      <span className="text-zinc-400">{label}</span>
      <span className="truncate font-mono-code text-zinc-200" title={value}>
        {value}
      </span>
    </div>
  );
}
