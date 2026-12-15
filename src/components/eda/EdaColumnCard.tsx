import {
  AlertTriangle,
  BarChart2,
  KeyRound,
  Lock,
  Play,
  ShieldAlert,
} from "lucide-react";
import { formatEdaNumber, formatEdaPercent } from "../../lib/eda-helpers";
import { useEdaStore } from "../../store/useEdaStore";
import type { ColumnProfileSummary, EdaColumnDescriptor } from "../../types/ipc";
import { MiniSparkChart } from "./charts/EdaCharts";

interface EdaColumnCardProps {
  column: EdaColumnDescriptor;
  summary?: ColumnProfileSummary;
  selected: boolean;
  isProfilingThis: boolean;
  activeDrilldown: boolean;
  onToggleSelect: () => void;
  onProfileSingle: () => void;
  onOpenDrilldown: () => void;
}

export function EdaColumnCard({
  column,
  summary,
  selected,
  isProfilingThis,
  activeDrilldown,
  onToggleSelect,
  onProfileSingle,
  onOpenDrilldown,
}: EdaColumnCardProps) {
  const nullPct = summary?.nullPct ?? 0;
  const nonNullPct = Math.max(0, 100 - nullPct);
  const topAlert = summary?.alerts[0];

  return (
    <div
      onClick={onOpenDrilldown}
      className={`group flex h-full cursor-pointer flex-col justify-between rounded-lg border p-3 transition ${
        column.isRestricted
          ? "border-zinc-800/70 bg-zinc-900/30 opacity-75"
          : activeDrilldown
            ? "border-sky-500 bg-zinc-900/90 ring-1 ring-sky-500/40"
            : "border-zinc-800 bg-zinc-900/60 hover:border-zinc-700 hover:bg-zinc-900/90"
      }`}
    >
      {/* Top header: Checkbox + Column Name + Badges */}
      <div>
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2">
            <input
              type="checkbox"
              checked={selected}
              disabled={column.isRestricted}
              onClick={(e) => e.stopPropagation()}
              onChange={() => onToggleSelect()}
              title={
                column.isRestricted
                  ? "Restricted by policy tags"
                  : "Include in batch profiling"
              }
              className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded border-zinc-700 bg-zinc-950 accent-sky-500"
            />
            <div className="min-w-0">
              <div
                className="truncate font-mono-code text-xs font-semibold text-zinc-100"
                title={column.columnPath}
              >
                {column.columnPath}
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-1">
                <span className="rounded bg-zinc-950 px-1.5 py-0.5 font-mono-code text-[10px] text-zinc-400 ring-1 ring-zinc-800">
                  {column.dataType}
                  {column.mode.toUpperCase() === "REPEATED" ? "[]" : ""}
                </span>
                {column.isPartitionColumn && (
                  <span className="inline-flex items-center gap-0.5 rounded bg-sky-500/15 px-1 py-0.5 text-[10px] text-sky-300">
                    <KeyRound className="h-2.5 w-2.5" />
                    Partition
                  </span>
                )}
                {column.clusterOrder !== null && (
                  <span className="rounded bg-violet-500/15 px-1 py-0.5 text-[10px] text-violet-300">
                    Cluster #{column.clusterOrder + 1}
                  </span>
                )}
                {column.isRestricted && (
                  <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1 py-0.5 text-[10px] text-amber-300">
                    <Lock className="h-2.5 w-2.5" />
                    Policy Tag
                  </span>
                )}
              </div>
            </div>
          </div>

          {!summary && !column.isRestricted && (
            <button
              type="button"
              disabled={isProfilingThis}
              onClick={(e) => {
                e.stopPropagation();
                onProfileSingle();
              }}
              title="Profile just this column now"
              className="flex shrink-0 items-center gap-1 rounded border border-zinc-700 bg-zinc-950 px-2 py-0.5 text-[10px] font-medium text-zinc-200 transition hover:border-sky-500/60 hover:text-sky-300 disabled:opacity-50"
            >
              <Play className="h-2.5 w-2.5 fill-current" />
              <span>{isProfilingThis ? "Running..." : "Profile"}</span>
            </button>
          )}
        </div>

        {/* Restricted notice */}
        {column.isRestricted ? (
          <p className="mt-3 text-[11px] text-zinc-500">
            Excluded from scans due to BigQuery Policy Tag restrictions.
          </p>
        ) : summary?.error ? (
          <div className="mt-3 rounded border border-red-500/30 bg-red-500/10 p-2 text-[11px] text-red-200">
            {summary.error}
          </div>
        ) : summary ? (
          <div className="mt-2.5 space-y-2">
            {/* Completeness / Null rate bar */}
            <div>
              <div className="mb-1 flex items-center justify-between text-[10px] text-zinc-400">
                <span>
                  Non-null:{" "}
                  <strong className="font-medium text-zinc-200">
                    {formatEdaPercent(nonNullPct)}
                  </strong>
                </span>
                <span>
                  Null: {summary.nullCount.toLocaleString()} (
                  {formatEdaPercent(summary.nullPct)})
                </span>
              </div>
              <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                <div
                  style={{ width: `${nonNullPct}%` }}
                  className="bg-emerald-500/80"
                />
                <div
                  style={{ width: `${nullPct}%` }}
                  className="bg-amber-500/50"
                />
              </div>
            </div>

            {/* Key stats */}
            <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[11px]">
              <div className="flex items-center justify-between text-zinc-400">
                <span>Distinct</span>
                <span className="font-mono-code text-zinc-200">
                  {summary.distinctCount !== null
                    ? `${summary.distinctIsApprox ? "~" : ""}${summary.distinctCount.toLocaleString()}`
                    : "—"}
                </span>
              </div>
              {summary.mean !== null ? (
                <div className="flex items-center justify-between text-zinc-400">
                  <span>Mean</span>
                  <span className="font-mono-code text-zinc-200">
                    {formatEdaNumber(summary.mean)}
                  </span>
                </div>
              ) : summary.avgLen !== null ? (
                <div className="flex items-center justify-between text-zinc-400">
                  <span>Avg len</span>
                  <span className="font-mono-code text-zinc-200">
                    {formatEdaNumber(summary.avgLen, 1)}
                  </span>
                </div>
              ) : summary.arrayLenAvg !== null ? (
                <div className="flex items-center justify-between text-zinc-400">
                  <span>Avg items</span>
                  <span className="font-mono-code text-zinc-200">
                    {formatEdaNumber(summary.arrayLenAvg, 1)}
                  </span>
                </div>
              ) : summary.trueCount !== null ? (
                <div className="flex items-center justify-between text-zinc-400">
                  <span>TRUE</span>
                  <span className="font-mono-code text-emerald-300">
                    {summary.trueCount.toLocaleString()}
                  </span>
                </div>
              ) : (
                <div className="flex items-center justify-between text-zinc-400">
                  <span>Dups</span>
                  <span className="font-mono-code text-zinc-200">
                    {summary.duplicateCount !== null
                      ? summary.duplicateCount.toLocaleString()
                      : "—"}
                  </span>
                </div>
              )}

              {summary.minStr && (
                <div className="col-span-2 flex items-center justify-between gap-2 text-zinc-400">
                  <span className="shrink-0">Min / Max</span>
                  <span
                    className="truncate font-mono-code text-[10px] text-zinc-300"
                    title={`${summary.minStr} .. ${summary.maxStr ?? ""}`}
                  >
                    {summary.minStr} .. {summary.maxStr ?? "—"}
                  </span>
                </div>
              )}
            </div>

            {/* Mini chart */}
            <MiniSparkChart
              bins={summary.miniBins}
              categories={summary.topValues}
              onSelectCategory={(val) => {
                useEdaStore.getState().addFilter(
                  val === ""
                    ? {
                        column: column.columnPath,
                        fieldType: column.dataType,
                        op: "is_empty_string",
                        values: [],
                      }
                    : {
                        column: column.columnPath,
                        fieldType: column.dataType,
                        op: "eq",
                        values: [val],
                      }
                );
              }}
            />
          </div>
        ) : (
          <div className="mt-3 flex items-center gap-1.5 text-[11px] text-zinc-500">
            <BarChart2 className="h-3.5 w-3.5" />
            <span>
              {isProfilingThis
                ? "Profiling column..."
                : "Select or click card to inspect"}
            </span>
          </div>
        )}
      </div>

      {/* Footer Quality Alerts */}
      {summary && summary.alerts.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1 border-t border-zinc-800/70 pt-2">
          {summary.alerts.slice(0, 2).map((alert) => {
            const sev = alert.severity.toLowerCase();
            const colorCls =
              sev === "error"
                ? "border-red-500/40 bg-red-500/10 text-red-300"
                : sev === "warn" || sev === "warning"
                  ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                  : "border-sky-500/35 bg-sky-500/10 text-sky-300";
            return (
              <span
                key={alert.kind}
                title={alert.detail}
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium ${colorCls}`}
              >
                {topAlert?.severity === "error" ? (
                  <ShieldAlert className="h-2.5 w-2.5" />
                ) : (
                  <AlertTriangle className="h-2.5 w-2.5" />
                )}
                <span>{alert.label}</span>
              </span>
            );
          })}
          {summary.alerts.length > 2 && (
            <span className="text-[10px] text-zinc-500">
              +{summary.alerts.length - 2}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
