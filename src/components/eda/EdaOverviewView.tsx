import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AlertTriangle,
  CheckSquare,
  Info,
  Loader2,
  Play,
  Search,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  type EdaColumnTypeGroup,
  filterEdaColumns,
} from "../../lib/eda-helpers";
import { formatBytes, formatCostUsd } from "../../lib/format";
import { useEdaStore } from "../../store/useEdaStore";
import { EdaColumnCard } from "./EdaColumnCard";

const TYPE_GROUPS: { id: EdaColumnTypeGroup; label: string }[] = [
  { id: "all", label: "All" },
  { id: "numeric", label: "Numeric" },
  { id: "string", label: "String" },
  { id: "temporal", label: "Temporal" },
  { id: "boolean", label: "Boolean" },
  { id: "array", label: "Array" },
  { id: "other", label: "Other" },
];

export function EdaOverviewView() {
  const {
    preflight,
    scope,
    costEstimate,
    selectedColumnPaths,
    profiles,
    profiling,
    profilingPaths,
    autoRunSkippedReason,
    loadingPreflight,
    error,
    resultEvicted,
    drilldownColumnPath,
    toggleColumnSelection,
    selectColumns,
    clearColumnSelection,
    selectAllNonRestricted,
    switchToRemote,
    runProfile,
    profileSingleColumn,
    openColumnDrilldown,
    close,
  } = useEdaStore();

  const [search, setSearch] = useState("");
  const [typeGroup, setTypeGroup] = useState<EdaColumnTypeGroup>("all");
  const [onlyAlerts, setOnlyAlerts] = useState(false);
  const [onlyProfiled, setOnlyProfiled] = useState(false);
  const [onlySelected, setOnlySelected] = useState(false);

  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(1100);

  useEffect(() => {
    if (!scrollEl) return;
    if (scrollEl.clientWidth > 0) {
      setContainerWidth(scrollEl.clientWidth);
    }
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 0) setContainerWidth(w);
    });
    ro.observe(scrollEl);
    return () => ro.disconnect();
  }, [scrollEl]);

  const selectedSet = useMemo(
    () => new Set(selectedColumnPaths),
    [selectedColumnPaths]
  );
  const profilingSet = useMemo(() => new Set(profilingPaths), [profilingPaths]);

  const columns = useMemo(() => preflight?.columns ?? [], [preflight]);

  const filteredColumns = useMemo(
    () =>
      filterEdaColumns(columns, profiles, {
        search,
        typeGroup,
        onlyAlerts,
        onlyProfiled,
        onlySelected,
        selectedPaths: selectedSet,
      }),
    [columns, profiles, search, typeGroup, onlyAlerts, onlyProfiled, onlySelected, selectedSet]
  );

  const colsPerRow =
    containerWidth >= 1060 ? 3 : containerWidth >= 680 ? 2 : 1;
  const rowCount = Math.ceil(filteredColumns.length / colsPerRow);

  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollEl,
    estimateSize: () => 232,
    overscan: 3,
    paddingEnd: 16,
  });

  useEffect(() => {
    if (scrollEl) {
      rowVirtualizer.measure();
    }
  }, [scrollEl, colsPerRow, filteredColumns.length, rowVirtualizer]);

  const profiledCount = Object.keys(profiles).length;
  const alertColCount = useMemo(
    () =>
      Object.values(profiles).filter((p) => p.alerts.length > 0).length,
    [profiles]
  );

  if (loadingPreflight) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 text-xs text-zinc-400">
        <Loader2 className="h-5 w-5 animate-spin text-sky-400" />
        <span>Inspecting schema &amp; running preflight...</span>
      </div>
    );
  }

  if (error && columns.length === 0) {
    return (
      <div className="p-6">
        <div className="mx-auto max-w-2xl rounded-lg border border-red-500/40 bg-red-500/10 p-4 text-xs text-red-200">
          {error}
        </div>
      </div>
    );
  }

  const showRemoteCostGate =
    scope?.mode === "remote" && !profiling && profiledCount === 0 && !error;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Toolbar */}
      <div className="shrink-0 space-y-2 border-b border-zinc-800 bg-zinc-950/90 px-4 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Search + Type Filters */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter columns..."
                className="w-52 rounded-md border border-zinc-800 bg-zinc-900 py-1 pr-2.5 pl-8 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-sky-500"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {TYPE_GROUPS.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setTypeGroup(g.id)}
                  className={`rounded px-2 py-0.5 text-[11px] font-medium transition ${
                    typeGroup === g.id
                      ? "bg-sky-600 text-white"
                      : "bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                  }`}
                >
                  {g.label}
                </button>
              ))}
            </div>
          </div>

          {/* Quality + Selection Controls */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <button
              type="button"
              onClick={() => setOnlyAlerts((v) => !v)}
              className={`rounded border px-2 py-0.5 transition ${
                onlyAlerts
                  ? "border-amber-500/50 bg-amber-500/15 text-amber-200"
                  : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Alerts ({alertColCount})
            </button>
            <button
              type="button"
              onClick={() => setOnlyProfiled((v) => !v)}
              className={`rounded border px-2 py-0.5 transition ${
                onlyProfiled
                  ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200"
                  : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Profiled ({profiledCount}/{columns.length})
            </button>
            <button
              type="button"
              onClick={() => setOnlySelected((v) => !v)}
              className={`rounded border px-2 py-0.5 transition ${
                onlySelected
                  ? "border-sky-500/50 bg-sky-500/15 text-sky-200"
                  : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Selected ({selectedColumnPaths.length})
            </button>

            <span className="mx-1 h-3.5 w-px bg-zinc-800" />

            <button
              type="button"
              onClick={() =>
                selectColumns([
                  ...selectedColumnPaths,
                  ...filteredColumns.map((c) => c.columnPath),
                ])
              }
              className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-zinc-300 hover:bg-zinc-800"
            >
              <CheckSquare className="h-3 w-3 text-sky-400" />
              <span>Select Visible</span>
            </button>
            <button
              type="button"
              onClick={selectAllNonRestricted}
              className="rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-zinc-300 hover:bg-zinc-800"
            >
              All
            </button>
            <button
              type="button"
              onClick={clearColumnSelection}
              className="rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-zinc-300 hover:bg-zinc-800"
            >
              None
            </button>
          </div>
        </div>
      </div>

      {/* Scrollable Area with Advisories + Virtualized Cards */}
      <div ref={setScrollEl} className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        <div className="space-y-2.5 pb-3">
          {/* Runtime Error */}
          {error && (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
              {error}
            </div>
          )}

          {/* Evicted local result notice */}
          {resultEvicted && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              <span>
                The source query result tab was closed and removed from local memory.
              </span>
              <div className="flex items-center gap-2">
                {preflight?.canRunRemote && (
                  <button
                    type="button"
                    onClick={switchToRemote}
                    className="rounded bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-sky-500"
                  >
                    Switch to Remote Query
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void close()}
                  className="rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800"
                >
                  Exit EDA
                </button>
              </div>
            </div>
          )}

          {/* Truncated / auto-limited local result advisory */}
          {preflight?.canRunLocal &&
            !preflight.isLocalComplete &&
            scope?.mode === "local" && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                  <span>
                    Profiling local result subset ({preflight.loadedRows?.toLocaleString() ?? "?"}{" "}
                    rows — original output was truncated or auto-limited).
                  </span>
                </div>
                {preflight.canRunRemote && (
                  <button
                    type="button"
                    onClick={switchToRemote}
                    className="rounded bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-sky-500"
                  >
                    Profile Full Query Remotely
                  </button>
                )}
              </div>
            )}

          {/* VIEW / Partition metadata advisory */}
          {preflight?.metadataAdvisory && (
            <div className="flex items-start gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
              <span>{preflight.metadataAdvisory}</span>
            </div>
          )}

          {/* Dry-Run Cost Gate Banner */}
          {showRemoteCostGate && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-700 bg-zinc-900/80 px-4 py-3 text-xs">
              <div className="space-y-1">
                <div className="flex items-center gap-1.5 font-medium text-zinc-100">
                  <Sparkles className="h-3.5 w-3.5 text-sky-400" />
                  <span>Ready to Profile Remote BigQuery Source</span>
                </div>
                <p className="text-[11px] text-zinc-400">
                  {autoRunSkippedReason
                    ? `${autoRunSkippedReason}. `
                    : "Review scan estimate or pick specific columns below. "}
                  {costEstimate?.valid && costEstimate.totalBytesProcessed !== null
                    ? `Dry-run estimate for ${selectedColumnPaths.length} column(s): ${formatBytes(costEstimate.totalBytesProcessed)} (${formatCostUsd(costEstimate.estimatedCostUsd)}).`
                    : costEstimate?.error ?? ""}
                </p>
              </div>
              <button
                type="button"
                disabled={
                  selectedColumnPaths.length === 0 ||
                  Boolean(costEstimate && !costEstimate.valid)
                }
                onClick={() => void runProfile(selectedColumnPaths, true)}
                className="flex shrink-0 items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Profile Selected ({selectedColumnPaths.length})</span>
              </button>
            </div>
          )}
        </div>

        {/* Virtualized Column Grid */}
        {filteredColumns.length === 0 ? (
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-8 text-center text-xs text-zinc-500">
            No columns match the current filter criteria.
          </div>
        ) : (
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              position: "relative",
              width: "100%",
            }}
          >
            {rowVirtualizer.getVirtualItems().map((virtualRow) => {
              const startIdx = virtualRow.index * colsPerRow;
              const rowCols = filteredColumns.slice(
                startIdx,
                startIdx + colsPerRow
              );
              return (
                <div
                  key={virtualRow.key}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                  className="pb-3"
                >
                  <div
                    style={{
                      gridTemplateColumns: `repeat(${colsPerRow}, minmax(0, 1fr))`,
                    }}
                    className="grid gap-3"
                  >
                    {rowCols.map((col) => (
                      <div key={col.columnPath} className="h-[220px]">
                        <EdaColumnCard
                          column={col}
                          summary={profiles[col.columnPath]}
                          selected={selectedSet.has(col.columnPath)}
                          isProfilingThis={profilingSet.has(col.columnPath)}
                          activeDrilldown={
                            drilldownColumnPath === col.columnPath
                          }
                          onToggleSelect={() =>
                            toggleColumnSelection(col.columnPath)
                          }
                          onProfileSingle={() =>
                            void profileSingleColumn(col.columnPath)
                          }
                          onOpenDrilldown={() =>
                            void openColumnDrilldown(col.columnPath, false)
                          }
                        />
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
