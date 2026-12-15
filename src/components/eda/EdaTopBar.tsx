import {
  ArrowLeft,
  BarChart3,
  Check,
  Code2,
  Database,
  DollarSign,
  FileCode2,
  Loader2,
  Play,
  Square,
  Table2,
  X,
} from "lucide-react";
import { formatBytes, formatCostUsd } from "../../lib/format";
import { useEdaStore } from "../../store/useEdaStore";
import type { EdaSamplingConfig } from "../../types/ipc";

function samplingKey(sampling: EdaSamplingConfig): string {
  switch (sampling.kind) {
    case "full":
      return "full";
    case "table_sample":
      return `sample:${sampling.percent}`;
    case "row_limit":
      return `limit:${sampling.limit}`;
  }
}

function parseSamplingKey(value: string): EdaSamplingConfig {
  if (value === "full") return { kind: "full" };
  if (value.startsWith("sample:")) {
    return { kind: "table_sample", percent: Number(value.slice(7)) || 10 };
  }
  if (value.startsWith("limit:")) {
    return { kind: "row_limit", limit: Number(value.slice(6)) || 100000 };
  }
  return { kind: "full" };
}

export function EdaTopBar() {
  const {
    activeTab,
    source,
    preflight,
    scope,
    costEstimate,
    estimatingCost,
    selectedColumnPaths,
    profiling,
    batchProgress,
    totalBytesProcessed,
    totalEstimatedCostUsd,
    profiledRowCount,
    loadingPreflight,
    setActiveTab,
    updateScope,
    runProfile,
    cancelInFlight,
    ejectToSql,
    close,
  } = useEdaStore();

  const isTable =
    source?.kind === "table" &&
    (preflight?.resourceType ?? "TABLE").toUpperCase() === "TABLE";
  const isLocal = scope?.mode === "local";
  const partitionField = preflight?.partitionField;
  const partitionType = preflight?.partitionFieldType ?? "DATE";
  const partitionFilter = scope?.partitionFilter;
  const requiresPartitionWarning =
    Boolean(preflight?.requirePartitionFilter) &&
    !isLocal &&
    !partitionFilter?.start &&
    !partitionFilter?.end;

  const sourceIcon =
    source?.kind === "table" ? (
      <Table2 className="h-4 w-4 text-sky-400" />
    ) : source?.kind === "query_result" ? (
      <Database className="h-4 w-4 text-emerald-400" />
    ) : (
      <FileCode2 className="h-4 w-4 text-violet-400" />
    );

  const estBytes = costEstimate?.totalBytesProcessed ?? null;
  const estCost = costEstimate?.estimatedCostUsd ?? null;

  return (
    <header className="shrink-0 border-b border-zinc-800 bg-zinc-950 px-4 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Left: Back + Source Identity */}
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={() => void close()}
            title="Exit EDA mode and return to SQL workspace (Esc)"
            className="flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-200 transition hover:border-zinc-700 hover:bg-zinc-800"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to SQL</span>
          </button>

          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-zinc-800 bg-zinc-900">
            {sourceIcon}
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <BarChart3 className="h-3.5 w-3.5 shrink-0 text-sky-400" />
              <span className="truncate font-mono-code text-xs font-semibold text-zinc-100">
                {preflight?.sourceLabel ?? "Loading EDA source..."}
              </span>
              {preflight && (
                <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] font-medium text-sky-300 ring-1 ring-zinc-800">
                  {preflight.resourceType}
                </span>
              )}
              {scope && (
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium ring-1 ${
                    isLocal
                      ? "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30"
                      : "bg-sky-500/15 text-sky-300 ring-sky-500/30"
                  }`}
                >
                  {isLocal ? "Local ($0)" : "Remote BigQuery"}
                </span>
              )}
              {preflight?.location && (
                <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-400 ring-1 ring-zinc-800">
                  {preflight.location}
                </span>
              )}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
              {profiledRowCount !== null ? (
                <span>{profiledRowCount.toLocaleString()} profiled rows</span>
              ) : preflight?.loadedRows != null && isLocal ? (
                <span>{preflight.loadedRows.toLocaleString()} local rows</span>
              ) : preflight?.estimatedRows != null ? (
                <span>~{preflight.estimatedRows.toLocaleString()} est. rows</span>
              ) : null}
              {preflight?.estimatedBytes != null && !isLocal && (
                <span>Table size: {formatBytes(preflight.estimatedBytes)}</span>
              )}
              {totalBytesProcessed > 0 && !isLocal && (
                <span className="text-zinc-300">
                  Session billed: {formatBytes(totalBytesProcessed)} (
                  {formatCostUsd(totalEstimatedCostUsd)})
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Right: Cost indicator + Run/Cancel + Open in SQL */}
        <div className="flex flex-wrap items-center gap-2">
          {!isLocal && scope && (
            <div
              title={
                costEstimate?.error ??
                (estBytes !== null
                  ? `Dry-run scan for ${selectedColumnPaths.length} selected column(s)`
                  : "Dry-run estimate pending")
              }
              className={`flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] ${
                costEstimate && !costEstimate.valid
                  ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                  : "border-zinc-800 bg-zinc-900 text-zinc-300"
              }`}
            >
              {estimatingCost ? (
                <Loader2 className="h-3 w-3 animate-spin text-sky-400" />
              ) : (
                <DollarSign className="h-3 w-3 text-emerald-400" />
              )}
              {costEstimate && !costEstimate.valid ? (
                <span className="max-w-52 truncate">
                  {costEstimate.requiredPartitionColumn
                    ? `Filter required: ${costEstimate.requiredPartitionColumn}`
                    : costEstimate.error ?? "Dry run error"}
                </span>
              ) : (
                <span className="tabular-nums">
                  Est. {formatBytes(estBytes)} ({formatCostUsd(estCost)})
                </span>
              )}
            </div>
          )}

          {profiling ? (
            <button
              type="button"
              onClick={() => void cancelInFlight()}
              className="flex items-center gap-1.5 rounded-md border border-red-500/40 bg-red-500/15 px-3 py-1 text-xs font-medium text-red-200 transition hover:bg-red-500/25"
            >
              <Square className="h-3 w-3 fill-current" />
              <span>
                Cancel
                {batchProgress
                  ? ` (${batchProgress.done}/${batchProgress.total})`
                  : ""}
              </span>
            </button>
          ) : (
            <button
              type="button"
              disabled={
                loadingPreflight ||
                !scope ||
                selectedColumnPaths.length === 0 ||
                Boolean(costEstimate && !costEstimate.valid && !isLocal)
              }
              onClick={() => void runProfile(selectedColumnPaths, true)}
              className="flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1 text-xs font-medium text-white transition hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Play className="h-3 w-3 fill-current" />
              <span>Profile Selected ({selectedColumnPaths.length})</span>
            </button>
          )}

          <button
            type="button"
            disabled={!source || !scope}
            onClick={() => void ejectToSql({ kind: "filtered_data" })}
            title="Open current EDA scope SQL in a new editor tab"
            className="flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-200 transition hover:border-zinc-700 hover:bg-zinc-800 disabled:opacity-45"
          >
            <Code2 className="h-3.5 w-3.5 text-sky-400" />
            <span>Open in SQL</span>
          </button>
        </div>
      </div>

      {/* Second row: View switcher + Scope controls */}
      {scope && preflight && (
        <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-zinc-800/70 pt-2 text-xs">
          {/* Sub-view switcher */}
          <div className="flex items-center rounded-md border border-zinc-800 bg-zinc-900 p-0.5 text-[11px]">
            {(
              [
                { id: "overview", label: "Overview" },
                { id: "group_by", label: "Group & Aggregate" },
                { id: "preview", label: "Data Preview" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`rounded px-2.5 py-0.5 font-medium transition ${
                  activeTab === tab.id
                    ? "bg-zinc-800 text-zinc-100 shadow-xs"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Execution mode switch */}
          {preflight.canRunLocal && preflight.canRunRemote && (
            <div className="flex items-center rounded-md border border-zinc-800 bg-zinc-900 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => updateScope({ mode: "local" })}
                className={`rounded px-2 py-0.5 font-medium transition ${
                  scope.mode === "local"
                    ? "bg-emerald-600 text-white"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                Local
              </button>
              <button
                type="button"
                onClick={() =>
                  updateScope({
                    mode: "remote",
                    sampling: { kind: "full" },
                  })
                }
                className={`rounded px-2 py-0.5 font-medium transition ${
                  scope.mode === "remote"
                    ? "bg-sky-600 text-white"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                Remote
              </button>
            </div>
          )}

          {/* Sampling / Limit selector (Remote only) */}
          {!isLocal && (
            <label className="flex items-center gap-1.5 text-[11px] text-zinc-400">
              <span>Scope:</span>
              <select
                value={samplingKey(scope.sampling)}
                onChange={(e) =>
                  updateScope({ sampling: parseSamplingKey(e.target.value) })
                }
                className="rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 outline-none focus:border-sky-500"
              >
                <option value="full">Full Dataset</option>
                {isTable ? (
                  <>
                    <option value="sample:1">TABLESAMPLE SYSTEM (1%)</option>
                    <option value="sample:5">TABLESAMPLE SYSTEM (5%)</option>
                    <option value="sample:10">TABLESAMPLE SYSTEM (10%)</option>
                    <option value="sample:25">TABLESAMPLE SYSTEM (25%)</option>
                  </>
                ) : (
                  <>
                    <option value="limit:10000">LIMIT 10,000</option>
                    <option value="limit:100000">LIMIT 100,000</option>
                    <option value="limit:1000000">LIMIT 1,000,000</option>
                  </>
                )}
              </select>
            </label>
          )}

          {/* Approximate vs Exact toggle (Remote only) */}
          {!isLocal && (
            <button
              type="button"
              onClick={() => updateScope({ approximate: !scope.approximate })}
              title="Toggle between fast BigQuery APPROX_* functions and exact aggregations"
              className={`flex items-center gap-1 rounded border px-2 py-1 text-[11px] transition ${
                scope.approximate
                  ? "border-sky-500/40 bg-sky-500/15 text-sky-200"
                  : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700"
              }`}
            >
              {scope.approximate && <Check className="h-3 w-3" />}
              <span>{scope.approximate ? "Approx (~fast)" : "Exact Aggs"}</span>
            </button>
          )}

          {/* Partition filter controls (Remote when partition column known) */}
          {!isLocal && partitionField && (
            <div
              className={`flex flex-wrap items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] ${
                requiresPartitionWarning
                  ? "border-amber-500/50 bg-amber-500/10 text-amber-200"
                  : "border-zinc-800 bg-zinc-900/70 text-zinc-300"
              }`}
            >
              <span className="font-mono-code text-sky-300">
                {partitionField}
              </span>
              {preflight.requirePartitionFilter && (
                <span className="rounded bg-amber-500/20 px-1 text-[10px] text-amber-300">
                  Required
                </span>
              )}
              <input
                type="date"
                value={partitionFilter?.start ?? ""}
                onChange={(e) =>
                  updateScope({
                    partitionFilter: {
                      column: partitionField,
                      fieldType: partitionType,
                      start: e.target.value || null,
                      end: partitionFilter?.end ?? null,
                    },
                  })
                }
                aria-label="Partition start date"
                className="rounded border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 text-[11px] text-zinc-200 outline-none focus:border-sky-500"
              />
              <span className="text-zinc-500">to</span>
              <input
                type="date"
                value={partitionFilter?.end ?? ""}
                onChange={(e) =>
                  updateScope({
                    partitionFilter: {
                      column: partitionField,
                      fieldType: partitionType,
                      start: partitionFilter?.start ?? null,
                      end: e.target.value || null,
                    },
                  })
                }
                aria-label="Partition end date"
                className="rounded border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 text-[11px] text-zinc-200 outline-none focus:border-sky-500"
              />
              {(partitionFilter?.start || partitionFilter?.end) && (
                <button
                  type="button"
                  onClick={() => updateScope({ partitionFilter: null })}
                  title="Clear partition filter"
                  className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </header>
  );
}
