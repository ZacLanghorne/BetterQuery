import {
  ArrowLeft,
  BarChart3,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Database,
  ExternalLink,
  FileCode2,
  KeyRound,
  Layers,
  LayoutGrid,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  Table2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { buildSelectQueryForResource } from "../../lib/context-menu-utils";
import { formatBytes } from "../../lib/format";
import {
  buildInspectorColumnRows,
  collectExpandableColumnPaths,
  type InspectorColumnFilterMode,
} from "../../lib/inspector-column-tree";
import { useEdaStore } from "../../store/useEdaStore";
import { useExplorerStore } from "../../store/useExplorerStore";
import { useToastStore } from "../../store/useToastStore";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { ResourceTypeIcon } from "./ResourceTree";

type InspectorTab = "schema" | "details" | "ddl";

function formatTimestampMs(ms: number | null): string {
  if (!ms || !Number.isFinite(ms)) return "—";
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return "—";
  }
}

export function ObjectInspectorModal() {
  const {
    inspectorStack,
    inspectorDetail,
    inspectorLoading,
    inspectorError,
    openObjectInspector,
    popObjectInspector,
    closeObjectInspector,
    previewResource,
  } = useExplorerStore();
  const { createTab } = useWorkspaceStore();
  const { showToast } = useToastStore();

  const [activeTab, setActiveTab] = useState<InspectorTab>("schema");
  const [colSearch, setColSearch] = useState("");
  const [colModeFilter, setColModeFilter] =
    useState<InspectorColumnFilterMode>("all");
  const [expandedStructPaths, setExpandedStructPaths] = useState<
    Record<string, boolean>
  >({});
  const [filterCollapsedPaths, setFilterCollapsedPaths] = useState<
    Record<string, boolean>
  >({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const currentTarget =
    inspectorStack.length > 0
      ? inspectorStack[inspectorStack.length - 1]
      : null;

  useEffect(() => {
    if (!currentTarget) return;
    setColSearch("");
    setColModeFilter("all");
    setExpandedStructPaths({});
    setFilterCollapsedPaths({});
  }, [
    currentTarget?.projectId,
    currentTarget?.datasetId,
    currentTarget?.resourceName,
  ]);

  useEffect(() => {
    setFilterCollapsedPaths({});
  }, [colSearch, colModeFilter]);

  useEffect(() => {
    if (!currentTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (activeTab === "schema" && colSearch.length > 0) {
        e.preventDefault();
        setColSearch("");
        return;
      }
      if (inspectorStack.length > 1) {
        e.preventDefault();
        void popObjectInspector();
        return;
      }
      closeObjectInspector();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    currentTarget,
    activeTab,
    colSearch,
    inspectorStack.length,
    popObjectInspector,
    closeObjectInspector,
  ]);

  const expandablePaths = useMemo(
    () => collectExpandableColumnPaths(inspectorDetail?.columns ?? []),
    [inspectorDetail?.columns]
  );

  const isFilteringColumns =
    colSearch.trim().length > 0 || colModeFilter !== "all";

  const visibleColumnRows = useMemo(
    () =>
      buildInspectorColumnRows(inspectorDetail?.columns ?? [], {
        search: colSearch,
        modeFilter: colModeFilter,
        expandedPaths: expandedStructPaths,
        filterCollapsedPaths,
      }),
    [
      inspectorDetail?.columns,
      colSearch,
      colModeFilter,
      expandedStructPaths,
      filterCollapsedPaths,
    ]
  );

  const toggleStructExpanded = (columnPath: string, currentlyExpanded: boolean) => {
    if (isFilteringColumns) {
      setFilterCollapsedPaths((prev) => ({
        ...prev,
        [columnPath]: currentlyExpanded,
      }));
      if (!currentlyExpanded) {
        setExpandedStructPaths((prev) => ({ ...prev, [columnPath]: true }));
      }
      return;
    }
    setExpandedStructPaths((prev) => ({
      ...prev,
      [columnPath]: !currentlyExpanded,
    }));
  };

  const expandAllStructs = () => {
    const next: Record<string, boolean> = {};
    for (const path of expandablePaths) {
      next[path] = true;
    }
    setExpandedStructPaths(next);
    setFilterCollapsedPaths({});
  };

  const collapseAllStructs = () => {
    setExpandedStructPaths({});
    if (isFilteringColumns) {
      const nextCollapsed: Record<string, boolean> = {};
      for (const path of expandablePaths) {
        nextCollapsed[path] = true;
      }
      setFilterCollapsedPaths(nextCollapsed);
    }
  };

  const counts = useMemo(() => {
    const cols = inspectorDetail?.columns ?? [];
    return {
      total: cols.length,
      partitionCluster: cols.filter(
        (c) =>
          c.isPartitionColumn ||
          c.clusterOrder !== null ||
          c.isPrimaryKey ||
          c.isForeignKey
      ).length,
      restricted: cols.filter((c) => c.isRestricted).length,
    };
  }, [inspectorDetail?.columns]);

  if (!currentTarget) return null;

  const fqn = `\`${currentTarget.projectId}.${currentTarget.datasetId}.${currentTarget.resourceName}\``;
  const effectiveType =
    inspectorDetail?.resourceType ?? currentTarget.resourceType ?? "TABLE";
  const isRoutine = effectiveType.toUpperCase() === "ROUTINE";

  const copyWithFeedback = async (
    text: string,
    key: string,
    toastLabel: string
  ) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    showToast(toastLabel, "success");
    window.setTimeout(() => {
      setCopiedKey((cur) => (cur === key ? null : cur));
    }, 1500);
  };

  return (
    <div
      onClick={closeObjectInspector}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-[84vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            {inspectorStack.length > 1 && (
              <button
                type="button"
                onClick={() => void popObjectInspector()}
                title="Back to previous inspected object"
                className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back</span>
              </button>
            )}
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-zinc-900 ring-1 ring-zinc-800">
              <ResourceTypeIcon type={effectiveType} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate font-mono-code text-sm font-semibold text-zinc-100">
                  {fqn}
                </h2>
                <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] font-medium text-sky-300 ring-1 ring-zinc-800">
                  {effectiveType}
                </span>
                {inspectorDetail?.location && (
                  <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-400 ring-1 ring-zinc-800">
                    {inspectorDetail.location}
                  </span>
                )}
              </div>
              {inspectorDetail?.friendlyName && (
                <p className="truncate text-xs text-zinc-400">
                  {inspectorDetail.friendlyName}
                </p>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                void copyWithFeedback(fqn, "fqn", "Copied backticked object ID")
              }
              className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:border-zinc-700 hover:bg-zinc-800"
            >
              {copiedKey === "fqn" ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5 text-zinc-400" />
              )}
              <span>Copy ID</span>
            </button>

            {!isRoutine && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const sql = buildSelectQueryForResource(
                      currentTarget.projectId,
                      currentTarget.datasetId,
                      currentTarget.resourceName,
                      effectiveType
                    );
                    void createTab(sql, currentTarget.resourceName);
                    closeObjectInspector();
                  }}
                  className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:border-zinc-700 hover:bg-zinc-800"
                >
                  <FileCode2 className="h-3.5 w-3.5 text-sky-400" />
                  <span>Open SELECT</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void previewResource({
                      projectId: currentTarget.projectId,
                      datasetId: currentTarget.datasetId,
                      resourceName: currentTarget.resourceName,
                      resourceType: effectiveType,
                    });
                    closeObjectInspector();
                  }}
                  className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:border-zinc-700 hover:bg-zinc-800"
                >
                  <Play className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Preview</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    closeObjectInspector();
                    void useEdaStore
                      .getState()
                      .openForTable(
                        currentTarget.projectId,
                        currentTarget.datasetId,
                        currentTarget.resourceName,
                        effectiveType
                      );
                  }}
                  className="flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-xs font-medium text-sky-200 hover:bg-sky-500/25"
                >
                  <BarChart3 className="h-3.5 w-3.5 text-sky-400" />
                  <span>Explore Data (EDA)</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() =>
                void openObjectInspector(currentTarget, false)
              }
              disabled={inspectorLoading}
              title="Refresh object metadata from BigQuery"
              className="rounded-md border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  inspectorLoading ? "animate-spin text-sky-400" : ""
                }`}
              />
            </button>

            <button
              type="button"
              onClick={closeObjectInspector}
              className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {inspectorLoading && !inspectorDetail ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-xs text-zinc-400">
            <Loader2 className="h-6 w-6 animate-spin text-sky-400" />
            <span>Loading full object metadata from BigQuery...</span>
          </div>
        ) : inspectorError && !inspectorDetail ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <div className="flex max-w-lg items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-left text-xs text-rose-300">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{inspectorError}</span>
            </div>
            <button
              type="button"
              onClick={() => void openObjectInspector(currentTarget, false)}
              className="rounded-md border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-200 hover:bg-zinc-800"
            >
              Retry
            </button>
          </div>
        ) : inspectorDetail ? (
          <>
            {/* Summary Strip */}
            <div className="border-b border-zinc-800 bg-zinc-900/30 px-5 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5">
                <div>
                  <span className="text-zinc-500">Rows: </span>
                  <span className="font-mono-code font-medium text-zinc-200">
                    {inspectorDetail.numRows !== null
                      ? inspectorDetail.numRows.toLocaleString()
                      : "—"}
                  </span>
                </div>
                <div>
                  <span className="text-zinc-500">Size: </span>
                  <span className="font-mono-code font-medium text-zinc-200">
                    {inspectorDetail.numBytes !== null
                      ? formatBytes(inspectorDetail.numBytes)
                      : "—"}
                  </span>
                </div>
                <div>
                  <span className="text-zinc-500">Partitioning: </span>
                  <span className="font-mono-code font-medium text-zinc-200">
                    {inspectorDetail.partitioningInfo ?? "None"}
                  </span>
                  {inspectorDetail.requirePartitionFilter && (
                    <span className="ml-1.5 rounded bg-amber-500/15 px-1.5 py-0.2 text-[10px] font-medium text-amber-300">
                      Filter required
                    </span>
                  )}
                </div>
                <div>
                  <span className="text-zinc-500">Clustering: </span>
                  <span className="font-mono-code font-medium text-zinc-200">
                    {inspectorDetail.clusteringFields.length > 0
                      ? inspectorDetail.clusteringFields.join(", ")
                      : "None"}
                  </span>
                </div>
                <div>
                  <span className="text-zinc-500">Modified: </span>
                  <span className="text-zinc-300">
                    {formatTimestampMs(inspectorDetail.lastModifiedTimeMs)}
                  </span>
                </div>
              </div>
              {inspectorDetail.description && (
                <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-400">
                  {inspectorDetail.description}
                </p>
              )}
            </div>

            {/* Sub-Tabs */}
            <div className="flex items-center justify-between border-b border-zinc-800 px-5">
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => setActiveTab("schema")}
                  className={`flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition ${
                    activeTab === "schema"
                      ? "border-sky-500 text-zinc-100"
                      : "border-transparent text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <Table2 className="h-3.5 w-3.5 text-sky-400" />
                  <span>
                    {isRoutine ? "Parameters" : "Schema"} ({counts.total})
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab("details")}
                  className={`flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition ${
                    activeTab === "details"
                      ? "border-sky-500 text-zinc-100"
                      : "border-transparent text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <Layers className="h-3.5 w-3.5 text-violet-400" />
                  <span>
                    Details &amp; Lineage
                    {inspectorDetail.underlyingTables.length > 0
                      ? ` (${inspectorDetail.underlyingTables.length})`
                      : ""}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab("ddl")}
                  className={`flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition ${
                    activeTab === "ddl"
                      ? "border-sky-500 text-zinc-100"
                      : "border-transparent text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <Code2 className="h-3.5 w-3.5 text-emerald-400" />
                  <span>DDL</span>
                </button>
              </div>
              {inspectorLoading && (
                <span className="flex items-center gap-1.5 text-[11px] text-sky-300">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Refreshing...
                </span>
              )}
            </div>

            {/* Tab Body */}
            {activeTab === "schema" && (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-5 py-2.5">
                  <div className="relative w-72 max-w-full">
                    <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-zinc-500" />
                    <input
                      type="text"
                      value={colSearch}
                      onChange={(e) => setColSearch(e.target.value)}
                      placeholder="Filter columns by name, type, description..."
                      className="w-full rounded-md border border-zinc-800 bg-zinc-900 py-1 pr-7 pl-8 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-sky-500 focus:outline-none"
                    />
                    {colSearch && (
                      <button
                        type="button"
                        onClick={() => setColSearch("")}
                        className="absolute top-1.5 right-1.5 rounded p-0.5 text-zinc-500 hover:text-zinc-200"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    {expandablePaths.length > 0 && (
                      <div className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[10px]">
                        <button
                          type="button"
                          onClick={expandAllStructs}
                          className="rounded px-1.5 py-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                        >
                          Expand all
                        </button>
                        <span className="text-zinc-700">|</span>
                        <button
                          type="button"
                          onClick={collapseAllStructs}
                          className="rounded px-1.5 py-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                        >
                          Collapse all
                        </button>
                      </div>
                    )}
                    <div className="inline-flex rounded-md border border-zinc-800 bg-zinc-900 p-0.5">
                      {(
                        [
                          { id: "all", label: `All (${counts.total})` },
                          {
                            id: "keys",
                            label: `Partition / Cluster / Keys (${counts.partitionCluster})`,
                          },
                          {
                            id: "restricted",
                            label: `Restricted (${counts.restricted})`,
                          },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setColModeFilter(opt.id)}
                          className={`rounded px-2 py-0.5 font-medium transition ${
                            colModeFilter === opt.id
                              ? "bg-sky-600 text-white"
                              : "text-zinc-400 hover:text-zinc-200"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="min-h-0 flex-1 overflow-auto">
                  {visibleColumnRows.length === 0 ? (
                    <div className="flex h-48 items-center justify-center text-xs text-zinc-500">
                      No columns match the current filter.
                    </div>
                  ) : (
                    <table className="w-full border-collapse text-left text-xs">
                      <thead className="sticky top-0 z-10 border-b border-zinc-800 bg-zinc-950 text-[11px] font-medium text-zinc-400">
                        <tr>
                          <th className="px-4 py-2">Column</th>
                          <th className="px-3 py-2">Type</th>
                          <th className="px-3 py-2">Mode</th>
                          <th className="px-3 py-2">Indicators</th>
                          <th className="px-4 py-2">Description</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-900">
                        {visibleColumnRows.map((row) => {
                          const col = row.column;
                          return (
                            <tr
                              key={`${col.columnPath}:${col.mode}`}
                              className={`align-top hover:bg-zinc-900/40 ${
                                row.isAncestorOnly ? "opacity-75" : ""
                              }`}
                            >
                              <td
                                style={{ paddingLeft: `${12 + col.depth * 16}px` }}
                                className="py-2 pr-3 font-mono-code text-zinc-100"
                                title={col.columnPath}
                              >
                                <div className="flex items-center gap-1.5">
                                  {row.hasChildren ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        toggleStructExpanded(
                                          col.columnPath,
                                          row.expanded
                                        )
                                      }
                                      aria-label={
                                        row.expanded
                                          ? `Collapse ${col.name}`
                                          : `Expand ${col.name}`
                                      }
                                      className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                                    >
                                      {row.expanded ? (
                                        <ChevronDown className="h-3.5 w-3.5" />
                                      ) : (
                                        <ChevronRight className="h-3.5 w-3.5" />
                                      )}
                                    </button>
                                  ) : (
                                    <span className="inline-block w-4 shrink-0" />
                                  )}
                                  {col.depth > 0 && (
                                    <span className="text-zinc-600">└</span>
                                  )}
                                  {row.hasChildren ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        toggleStructExpanded(
                                          col.columnPath,
                                          row.expanded
                                        )
                                      }
                                      className="text-left font-semibold text-amber-200 hover:underline"
                                    >
                                      {col.name}
                                    </button>
                                  ) : (
                                    <span
                                      className={
                                        col.dataType.toUpperCase() === "RECORD" ||
                                        col.dataType.toUpperCase() === "STRUCT"
                                          ? "font-semibold text-amber-200"
                                          : ""
                                      }
                                    >
                                      {col.name}
                                    </span>
                                  )}
                                  {row.hasChildren && (
                                    <span className="rounded bg-zinc-900 px-1.5 py-0.2 font-sans text-[10px] font-normal text-zinc-500 ring-1 ring-zinc-800">
                                      {row.childCount}
                                    </span>
                                  )}
                                </div>
                              </td>
                            <td className="px-3 py-2 font-mono-code text-[11px] text-sky-300">
                              {col.formattedType}
                            </td>
                            <td className="px-3 py-2">
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                  col.mode === "REQUIRED"
                                    ? "bg-amber-500/15 text-amber-300"
                                    : col.mode === "REPEATED"
                                      ? "bg-violet-500/15 text-violet-300"
                                      : "bg-zinc-900 text-zinc-400"
                                }`}
                              >
                                {col.mode}
                              </span>
                            </td>
                            <td className="px-3 py-2">
                              <div className="flex flex-wrap gap-1">
                                {col.isPartitionColumn && (
                                  <span
                                    title={`Partition column (${col.partitionKind ?? "TIME"})`}
                                    className="inline-flex items-center gap-1 rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300"
                                  >
                                    <Layers className="h-2.5 w-2.5" />
                                    Partition
                                    {col.partitionKind
                                      ? ` (${col.partitionKind})`
                                      : ""}
                                  </span>
                                )}
                                {col.clusterOrder !== null && (
                                  <span
                                    title={`Clustering column #${col.clusterOrder}`}
                                    className="inline-flex items-center gap-1 rounded bg-teal-500/15 px-1.5 py-0.5 text-[10px] font-medium text-teal-300"
                                  >
                                    <LayoutGrid className="h-2.5 w-2.5" />
                                    Cluster #{col.clusterOrder}
                                  </span>
                                )}
                                {col.isRestricted && (
                                  <span
                                    title={`Restricted via Policy Tags:\n${col.policyTags.join("\n")}`}
                                    className="inline-flex items-center gap-1 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-300"
                                  >
                                    <Lock className="h-2.5 w-2.5" />
                                    Restricted
                                  </span>
                                )}
                                {col.isPrimaryKey && (
                                  <span
                                    title="Primary Key"
                                    className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300"
                                  >
                                    <KeyRound className="h-2.5 w-2.5" />
                                    PK
                                  </span>
                                )}
                                {col.isForeignKey && (
                                  <span
                                    title="Foreign Key"
                                    className="inline-flex items-center gap-1 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300"
                                  >
                                    <KeyRound className="h-2.5 w-2.5" />
                                    FK
                                  </span>
                                )}
                              </div>
                            </td>
                              <td className="px-4 py-2 text-[11px] leading-relaxed text-zinc-400">
                                {col.description && (
                                  <div>{col.description}</div>
                                )}
                                {col.defaultValueExpression && (
                                  <div className="mt-0.5 font-mono-code text-[10px] text-zinc-500">
                                    DEFAULT {col.defaultValueExpression}
                                  </div>
                                )}
                                {col.collation && (
                                  <div className="mt-0.5 font-mono-code text-[10px] text-zinc-500">
                                    COLLATE {col.collation}
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            )}

            {activeTab === "details" && (
              <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5 text-xs">
                {/* Underlying Tables */}
                {(inspectorDetail.underlyingTables.length > 0 ||
                  inspectorDetail.viewQuery) && (
                  <section className="rounded-lg border border-zinc-800 bg-zinc-900/30 p-4">
                    <div className="mb-2.5 flex items-center justify-between gap-2">
                      <h3 className="font-semibold text-zinc-100">
                        Underlying Referenced Tables (
                        {inspectorDetail.underlyingTables.length})
                      </h3>
                      {inspectorDetail.underlyingTablesSource && (
                        <span className="rounded bg-zinc-900 px-2 py-0.5 text-[10px] text-zinc-400 ring-1 ring-zinc-800">
                          Source:{" "}
                          {inspectorDetail.underlyingTablesSource === "dry_run"
                            ? "BigQuery Dry-Run"
                            : inspectorDetail.underlyingTablesSource ===
                                "snapshot"
                              ? "Snapshot Definition"
                              : "SQL Parser"}
                        </span>
                      )}
                    </div>

                    {inspectorDetail.underlyingTables.length === 0 ? (
                      <p className="text-[11px] text-zinc-500">
                        No direct table references detected.
                      </p>
                    ) : (
                      <div className="divide-y divide-zinc-800/80 rounded-md border border-zinc-800 bg-zinc-950">
                        {inspectorDetail.underlyingTables.map((ref) => {
                          const refFqn = `\`${ref.projectId}.${ref.datasetId}.${ref.resourceName}\``;
                          return (
                            <div
                              key={`${ref.projectId}.${ref.datasetId}.${ref.resourceName}`}
                              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <Database className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                                <span className="truncate font-mono-code text-zinc-200">
                                  {refFqn}
                                </span>
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    void copyWithFeedback(
                                      refFqn,
                                      refFqn,
                                      "Copied referenced table ID"
                                    )
                                  }
                                  className="rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
                                >
                                  Copy ID
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    void openObjectInspector(ref, true);
                                  }}
                                  className="inline-flex items-center gap-1 rounded bg-sky-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-sky-500"
                                >
                                  <ExternalLink className="h-3 w-3" />
                                  Inspect
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                )}

                {/* View / Routine Query Definition */}
                {inspectorDetail.viewQuery && (
                  <section className="rounded-lg border border-zinc-800 bg-zinc-900/30 p-4">
                    <div className="mb-2.5 flex items-center justify-between gap-2">
                      <h3 className="font-semibold text-zinc-100">
                        {isRoutine ? "Routine Definition" : "View SQL Query"}
                      </h3>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            void copyWithFeedback(
                              inspectorDetail.viewQuery!,
                              "view-sql",
                              "Copied query SQL"
                            )
                          }
                          className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
                        >
                          <Copy className="h-3 w-3" />
                          Copy SQL
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void createTab(
                              inspectorDetail.viewQuery!,
                              `${inspectorDetail.resourceName} (Query)`
                            );
                            closeObjectInspector();
                          }}
                          className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-sky-300 hover:border-zinc-700 hover:text-sky-200"
                        >
                          <FileCode2 className="h-3 w-3" />
                          Open in New Tab
                        </button>
                      </div>
                    </div>
                    <pre className="max-h-64 overflow-auto rounded-md border border-zinc-800 bg-zinc-950 p-3 font-mono-code text-[11px] leading-relaxed text-zinc-200 whitespace-pre-wrap">
                      {inspectorDetail.viewQuery}
                    </pre>
                  </section>
                )}

                {/* General, Storage & Configuration Grid */}
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <section className="rounded-lg border border-zinc-800 bg-zinc-900/30 p-4">
                    <h3 className="mb-2.5 font-semibold text-zinc-100">
                      Object Metadata
                    </h3>
                    <dl className="grid grid-cols-2 gap-y-2 text-[11px]">
                      <dt className="text-zinc-500">Created</dt>
                      <dd className="text-zinc-200">
                        {formatTimestampMs(inspectorDetail.creationTimeMs)}
                      </dd>
                      <dt className="text-zinc-500">Last Modified</dt>
                      <dd className="text-zinc-200">
                        {formatTimestampMs(inspectorDetail.lastModifiedTimeMs)}
                      </dd>
                      <dt className="text-zinc-500">Expiration</dt>
                      <dd className="text-zinc-200">
                        {formatTimestampMs(inspectorDetail.expirationTimeMs)}
                      </dd>
                      <dt className="text-zinc-500">Partition Filter Req.</dt>
                      <dd className="text-zinc-200">
                        {inspectorDetail.requirePartitionFilter ? "Yes" : "No"}
                      </dd>
                      {inspectorDetail.materializedViewEnableRefresh !== null && (
                        <>
                          <dt className="text-zinc-500">MV Auto-Refresh</dt>
                          <dd className="text-zinc-200">
                            {inspectorDetail.materializedViewEnableRefresh
                              ? "Enabled"
                              : "Disabled"}
                          </dd>
                        </>
                      )}
                      {inspectorDetail.routineLanguage && (
                        <>
                          <dt className="text-zinc-500">Language</dt>
                          <dd className="text-zinc-200">
                            {inspectorDetail.routineLanguage}
                          </dd>
                        </>
                      )}
                      {inspectorDetail.routineDeterminism && (
                        <>
                          <dt className="text-zinc-500">Determinism</dt>
                          <dd className="text-zinc-200">
                            {inspectorDetail.routineDeterminism}
                          </dd>
                        </>
                      )}
                    </dl>
                  </section>

                  <section className="rounded-lg border border-zinc-800 bg-zinc-900/30 p-4">
                    <h3 className="mb-2.5 font-semibold text-zinc-100">
                      Storage Breakdown
                    </h3>
                    <dl className="grid grid-cols-2 gap-y-2 text-[11px]">
                      <dt className="text-zinc-500">Active Logical</dt>
                      <dd className="font-mono-code text-zinc-200">
                        {inspectorDetail.storage.activeLogicalBytes !== null
                          ? formatBytes(
                              inspectorDetail.storage.activeLogicalBytes
                            )
                          : "—"}
                      </dd>
                      <dt className="text-zinc-500">Long-Term Logical</dt>
                      <dd className="font-mono-code text-zinc-200">
                        {inspectorDetail.storage.longTermLogicalBytes !== null
                          ? formatBytes(
                              inspectorDetail.storage.longTermLogicalBytes
                            )
                          : "—"}
                      </dd>
                      <dt className="text-zinc-500">Active Physical</dt>
                      <dd className="font-mono-code text-zinc-200">
                        {inspectorDetail.storage.activePhysicalBytes !== null
                          ? formatBytes(
                              inspectorDetail.storage.activePhysicalBytes
                            )
                          : "—"}
                      </dd>
                      <dt className="text-zinc-500">Long-Term Physical</dt>
                      <dd className="font-mono-code text-zinc-200">
                        {inspectorDetail.storage.longTermPhysicalBytes !== null
                          ? formatBytes(
                              inspectorDetail.storage.longTermPhysicalBytes
                            )
                          : "—"}
                      </dd>
                    </dl>
                  </section>
                </div>

                {/* External URIs / Labels */}
                {inspectorDetail.externalSourceUris.length > 0 && (
                  <section className="rounded-lg border border-zinc-800 bg-zinc-900/30 p-4">
                    <h3 className="mb-2 font-semibold text-zinc-100">
                      External Source ({inspectorDetail.externalSourceFormat ?? "Unknown"})
                    </h3>
                    <ul className="space-y-1 font-mono-code text-[11px] text-zinc-300">
                      {inspectorDetail.externalSourceUris.map((uri) => (
                        <li key={uri}>{uri}</li>
                      ))}
                    </ul>
                  </section>
                )}

                {inspectorDetail.labels.length > 0 && (
                  <section className="rounded-lg border border-zinc-800 bg-zinc-900/30 p-4">
                    <h3 className="mb-2 font-semibold text-zinc-100">Labels</h3>
                    <div className="flex flex-wrap gap-1.5">
                      {inspectorDetail.labels.map(([k, v]) => (
                        <span
                          key={k}
                          className="rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5 font-mono-code text-[11px] text-zinc-300"
                        >
                          {k}={v}
                        </span>
                      ))}
                    </div>
                  </section>
                )}
              </div>
            )}

            {activeTab === "ddl" && (
              <div className="flex min-h-0 flex-1 flex-col p-5">
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <span className="text-xs text-zinc-400">
                    Reconstructed BigQuery Standard SQL DDL
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        void copyWithFeedback(
                          inspectorDetail.ddl,
                          "ddl",
                          "Copied DDL"
                        )
                      }
                      className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:border-zinc-700 hover:bg-zinc-800"
                    >
                      {copiedKey === "ddl" ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5 text-zinc-400" />
                      )}
                      <span>Copy DDL</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void createTab(
                          inspectorDetail.ddl,
                          `${inspectorDetail.resourceName} DDL`
                        );
                        closeObjectInspector();
                      }}
                      className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-sky-300 hover:border-zinc-700 hover:bg-zinc-800"
                    >
                      <FileCode2 className="h-3.5 w-3.5" />
                      <span>Open DDL in New Tab</span>
                    </button>
                  </div>
                </div>
                <pre className="min-h-0 flex-1 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-4 font-mono-code text-xs leading-relaxed text-zinc-200 whitespace-pre-wrap">
                  {inspectorDetail.ddl}
                </pre>
              </div>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
