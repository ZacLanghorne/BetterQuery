import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  Eye,
  Folder,
  FolderOpen,
  FunctionSquare,
  Loader2,
  Play,
  RefreshCw,
  Star,
  Table2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { buildFilteredTreeRows } from "../../lib/explorer-filter-tree";
import {
  mapResourceTypeToFavKind,
  useExplorerStore,
} from "../../store/useExplorerStore";
import type {
  CachedDatasetSummary,
  CachedProjectSummary,
  CachedResourceSummary,
} from "../../types/ipc";

type TreeRow =
  | { kind: "project"; project: CachedProjectSummary }
  | { kind: "dataset"; dataset: CachedDatasetSummary }
  | { kind: "resource"; resource: CachedResourceSummary }
  | {
      kind: "load_more_datasets";
      projectId: string;
      remaining: number;
    }
  | {
      kind: "load_more_resources";
      projectId: string;
      datasetId: string;
      remaining: number;
    }
  | { kind: "loading_placeholder"; key: string; depth: number; label: string };

const ROW_HEIGHT = 27;

export function ResourceTree() {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [collapsedFilterGroups, setCollapsedFilterGroups] = useState<
    Record<string, boolean>
  >({});

  const {
    projects,
    expandedProjects,
    expandedDatasets,
    datasetsByProject,
    resourcesByDataset,
    favourites,
    selectedResource,
    sidebarFilter,
    sidebarSearchHits,
    toggleProject,
    toggleDataset,
    loadDatasets,
    loadResources,
    refreshProject,
    refreshDataset,
    selectResource,
    toggleFavourite,
    previewResource,
  } = useExplorerStore();

  // Reset filter collapse state whenever the filter query changes
  useEffect(() => {
    setCollapsedFilterGroups({});
  }, [sidebarFilter]);

  const favKeySet = useMemo(() => {
    const s = new Set<string>();
    for (const f of favourites) {
      s.add(`${f.projectId}.${f.datasetId ?? ""}.${f.resourceName ?? ""}`);
    }
    return s;
  }, [favourites]);

  const flatRows = useMemo<TreeRow[]>(() => {
    const rows: TreeRow[] = [];
    for (const project of projects) {
      rows.push({ kind: "project", project });
      if (!expandedProjects[project.projectId]) continue;

      const dsBucket = datasetsByProject[project.projectId];
      if (!dsBucket || (dsBucket.loading && dsBucket.items.length === 0)) {
        rows.push({
          kind: "loading_placeholder",
          key: `loading-ds-${project.projectId}`,
          depth: 1,
          label: "Loading datasets...",
        });
        continue;
      }

      if (dsBucket.items.length === 0) {
        rows.push({
          kind: "loading_placeholder",
          key: `empty-ds-${project.projectId}`,
          depth: 1,
          label: "No cached datasets (click refresh)",
        });
        continue;
      }

      for (const dataset of dsBucket.items) {
        rows.push({ kind: "dataset", dataset });
        const key = `${project.projectId}.${dataset.datasetId}`;
        if (!expandedDatasets[key]) continue;

        const resBucket = resourcesByDataset[key];
        if (!resBucket || (resBucket.loading && resBucket.items.length === 0)) {
          rows.push({
            kind: "loading_placeholder",
            key: `loading-res-${key}`,
            depth: 2,
            label: "Loading tables & views...",
          });
          continue;
        }

        if (resBucket.items.length === 0) {
          rows.push({
            kind: "loading_placeholder",
            key: `empty-res-${key}`,
            depth: 2,
            label: "Empty dataset",
          });
          continue;
        }

        for (const resource of resBucket.items) {
          rows.push({ kind: "resource", resource });
        }

        if (resBucket.hasMore) {
          rows.push({
            kind: "load_more_resources",
            projectId: project.projectId,
            datasetId: dataset.datasetId,
            remaining: resBucket.total - resBucket.items.length,
          });
        }
      }

      if (dsBucket.hasMore) {
        rows.push({
          kind: "load_more_datasets",
          projectId: project.projectId,
          remaining: dsBucket.total - dsBucket.items.length,
        });
      }
    }
    return rows;
  }, [
    projects,
    expandedProjects,
    expandedDatasets,
    datasetsByProject,
    resourcesByDataset,
  ]);

  const filteredTreeRows = useMemo(
    () => buildFilteredTreeRows(sidebarSearchHits, collapsedFilterGroups),
    [sidebarSearchHits, collapsedFilterGroups]
  );

  const isFiltering = sidebarFilter.trim().length > 0;
  const itemCount = isFiltering ? filteredTreeRows.length : flatRows.length;

  const virtualizer = useVirtualizer({
    count: itemCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 16,
  });

  const toggleFilterGroup = (groupKey: string) => {
    setCollapsedFilterGroups((prev) => ({
      ...prev,
      [groupKey]: !prev[groupKey],
    }));
  };

  if (isFiltering) {
    return (
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto">
        {filteredTreeRows.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-zinc-500">
            No cached matches for &quot;{sidebarFilter}&quot;.
          </div>
        ) : (
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              position: "relative",
            }}
          >
            {virtualizer.getVirtualItems().map((vItem) => {
              const row = filteredTreeRows[vItem.index];
              if (!row) return null;

              const style: React.CSSProperties = {
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                height: `${vItem.size}px`,
                transform: `translateY(${vItem.start}px)`,
              };

              if (row.kind === "filtered_project") {
                const isFav = favKeySet.has(`${row.projectId}..`);
                return (
                  <div
                    key={`fp:${row.projectId}`}
                    style={style}
                    onClick={() => toggleFilterGroup(`p:${row.projectId}`)}
                    className="group flex cursor-pointer items-center justify-between gap-1 px-2 text-xs hover:bg-zinc-900/70"
                  >
                    <div className="flex min-w-0 items-center gap-1">
                      {row.collapsed ? (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                      )}
                      <Database className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                      <span className="truncate font-medium text-zinc-100">
                        {row.projectId}
                      </span>
                      <span className="shrink-0 text-[10px] text-zinc-500">
                        ({row.matchCount})
                      </span>
                    </div>

                    <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void refreshProject(row.projectId);
                        }}
                        title="Refresh project metadata"
                        className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                      >
                        <RefreshCw className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void toggleFavourite({
                            kind: "project",
                            projectId: row.projectId,
                          });
                        }}
                        title="Star project"
                        className={`rounded p-1 hover:bg-zinc-800 ${
                          isFav ? "text-amber-400" : "text-zinc-400"
                        }`}
                      >
                        <Star className={`h-3 w-3 ${isFav ? "fill-amber-400" : ""}`} />
                      </button>
                    </div>
                  </div>
                );
              }

              if (row.kind === "filtered_dataset") {
                const isFav = favKeySet.has(`${row.projectId}.${row.datasetId}.`);
                return (
                  <div
                    key={`fd:${row.projectId}.${row.datasetId}`}
                    style={{ ...style, paddingLeft: 18 }}
                    onClick={() =>
                      toggleFilterGroup(`d:${row.projectId}.${row.datasetId}`)
                    }
                    className="group flex cursor-pointer items-center justify-between gap-1 pr-2 text-xs hover:bg-zinc-900/70"
                  >
                    <div className="flex min-w-0 items-center gap-1">
                      {row.collapsed ? (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                      )}
                      {row.collapsed ? (
                        <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                      ) : (
                        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                      )}
                      <span className="truncate text-zinc-200">
                        {row.datasetId}
                      </span>
                      {row.matchCount > 0 && (
                        <span className="shrink-0 text-[10px] text-zinc-500">
                          ({row.matchCount})
                        </span>
                      )}
                    </div>

                    <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void navigator.clipboard.writeText(
                            `\`${row.projectId}.${row.datasetId}\``
                          );
                        }}
                        title="Copy backticked dataset ID"
                        className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                      >
                        <Copy className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void refreshDataset(row.projectId, row.datasetId);
                        }}
                        title="Refresh dataset"
                        className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                      >
                        <RefreshCw className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void toggleFavourite({
                            kind: "dataset",
                            projectId: row.projectId,
                            datasetId: row.datasetId,
                          });
                        }}
                        title="Star dataset"
                        className={`rounded p-1 hover:bg-zinc-800 ${
                          isFav ? "text-amber-400" : "text-zinc-400"
                        }`}
                      >
                        <Star className={`h-3 w-3 ${isFav ? "fill-amber-400" : ""}`} />
                      </button>
                    </div>
                  </div>
                );
              }

              const hit = row.hit;
              const isSelected =
                selectedResource?.projectId === hit.projectId &&
                selectedResource?.datasetId === hit.datasetId &&
                selectedResource?.resourceName === hit.resourceName;
              const isFav = favKeySet.has(
                `${hit.projectId}.${hit.datasetId}.${hit.resourceName}`
              );
              const favKind = mapResourceTypeToFavKind(hit.resourceType);

              return (
                <div
                  key={`fr:${hit.resourceType}:${hit.fqn}`}
                  style={{ ...style, paddingLeft: 36 }}
                  onClick={() =>
                    void selectResource({
                      projectId: hit.projectId,
                      datasetId: hit.datasetId,
                      resourceName: hit.resourceName,
                      resourceType: hit.resourceType,
                    })
                  }
                  onDoubleClick={() => {
                    window.dispatchEvent(
                      new CustomEvent("betterquery:insert-sql", {
                        detail: `\`${hit.fqn}\``,
                      })
                    );
                  }}
                  className={`group flex cursor-pointer items-center justify-between gap-1 pr-2 text-xs ${
                    isSelected
                      ? "bg-sky-500/15 text-sky-100"
                      : "text-zinc-300 hover:bg-zinc-900/70"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <ResourceTypeIcon type={hit.resourceType} />
                    <span className="truncate">{hit.resourceName}</span>
                  </div>

                  <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void navigator.clipboard.writeText(`\`${hit.fqn}\``);
                      }}
                      title="Copy backticked ID"
                      className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      <Copy className="h-3 w-3" />
                    </button>
                    {hit.resourceType !== "ROUTINE" && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void previewResource({
                            projectId: hit.projectId,
                            datasetId: hit.datasetId,
                            resourceName: hit.resourceName,
                            resourceType: hit.resourceType,
                          });
                        }}
                        title="Preview top 100 rows"
                        className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-emerald-300"
                      >
                        <Play className="h-3 w-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void toggleFavourite({
                          kind: favKind,
                          projectId: hit.projectId,
                          datasetId: hit.datasetId,
                          resourceName: hit.resourceName,
                        });
                      }}
                      title="Toggle favourite"
                      className={`rounded p-1 hover:bg-zinc-800 ${
                        isFav ? "text-amber-400" : "text-zinc-400"
                      }`}
                    >
                      <Star className={`h-3 w-3 ${isFav ? "fill-amber-400" : ""}`} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto">
      {projects.length === 0 ? (
        <div className="px-3 py-6 text-center text-xs text-zinc-500">
          Configure Billing or Visible Projects in Connection Settings.
        </div>
      ) : (
        <div
          style={{
            height: `${virtualizer.getTotalSize()}px`,
            position: "relative",
          }}
        >
          {virtualizer.getVirtualItems().map((vItem) => {
            const row = flatRows[vItem.index];
            if (!row) return null;

            const style: React.CSSProperties = {
              position: "absolute",
              top: 0,
              left: 0,
              width: "100%",
              height: `${vItem.size}px`,
              transform: `translateY(${vItem.start}px)`,
            };

            if (row.kind === "loading_placeholder") {
              return (
                <div
                  key={row.key}
                  style={{ ...style, paddingLeft: row.depth * 14 + 12 }}
                  className="flex items-center text-[11px] italic text-zinc-500"
                >
                  {row.label}
                </div>
              );
            }

            if (row.kind === "load_more_datasets") {
              return (
                <div
                  key={`more-ds-${row.projectId}`}
                  style={{ ...style, paddingLeft: 26 }}
                  className="flex items-center"
                >
                  <button
                    type="button"
                    onClick={() => void loadDatasets(row.projectId, true)}
                    className="text-[11px] text-sky-400 hover:underline"
                  >
                    Load more datasets ({row.remaining.toLocaleString()} remaining)...
                  </button>
                </div>
              );
            }

            if (row.kind === "load_more_resources") {
              return (
                <div
                  key={`more-res-${row.projectId}-${row.datasetId}`}
                  style={{ ...style, paddingLeft: 40 }}
                  className="flex items-center"
                >
                  <button
                    type="button"
                    onClick={() =>
                      void loadResources(row.projectId, row.datasetId, true)
                    }
                    className="text-[11px] text-sky-400 hover:underline"
                  >
                    Load more objects ({row.remaining.toLocaleString()} remaining)...
                  </button>
                </div>
              );
            }

            if (row.kind === "project") {
              const p = row.project;
              const isOpen = Boolean(expandedProjects[p.projectId]);
              const isFav = favKeySet.has(`${p.projectId}..`);
              return (
                <div
                  key={`proj-${p.projectId}`}
                  style={style}
                  onClick={() => void toggleProject(p.projectId)}
                  className="group flex cursor-pointer items-center justify-between gap-1 px-2 text-xs hover:bg-zinc-900/70"
                >
                  <div className="flex min-w-0 items-center gap-1">
                    {isOpen ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    )}
                    <Database className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                    <span className="truncate font-medium text-zinc-100">
                      {p.projectId}
                    </span>
                    {p.datasetCount > 0 && (
                      <span className="shrink-0 text-[10px] text-zinc-500">
                        ({p.datasetCount.toLocaleString()})
                      </span>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    {p.syncStatus === "syncing" && (
                      <Loader2 className="h-3 w-3 animate-spin text-sky-400" />
                    )}
                    <div className="hidden items-center gap-0.5 group-hover:flex">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void refreshProject(p.projectId);
                        }}
                        title="Refresh project metadata"
                        className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                      >
                        <RefreshCw className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void toggleFavourite({
                            kind: "project",
                            projectId: p.projectId,
                          });
                        }}
                        title="Star project"
                        className={`rounded p-1 hover:bg-zinc-800 ${
                          isFav ? "text-amber-400" : "text-zinc-400"
                        }`}
                      >
                        <Star className={`h-3 w-3 ${isFav ? "fill-amber-400" : ""}`} />
                      </button>
                    </div>
                  </div>
                </div>
              );
            }

            if (row.kind === "dataset") {
              const d = row.dataset;
              const key = `${d.projectId}.${d.datasetId}`;
              const isOpen = Boolean(expandedDatasets[key]);
              const isFav = favKeySet.has(`${d.projectId}.${d.datasetId}.`);
              return (
                <div
                  key={`ds-${key}`}
                  style={{ ...style, paddingLeft: 18 }}
                  onClick={() => void toggleDataset(d.projectId, d.datasetId)}
                  className="group flex cursor-pointer items-center justify-between gap-1 pr-2 text-xs hover:bg-zinc-900/70"
                >
                  <div className="flex min-w-0 items-center gap-1">
                    {isOpen ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    )}
                    {isOpen ? (
                      <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                    ) : (
                      <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                    )}
                    <span className="truncate text-zinc-200">{d.datasetId}</span>
                    {d.resourceCount > 0 && (
                      <span className="shrink-0 text-[10px] text-zinc-500">
                        ({d.resourceCount})
                      </span>
                    )}
                  </div>

                  <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void navigator.clipboard.writeText(
                          `\`${d.projectId}.${d.datasetId}\``
                        );
                      }}
                      title="Copy backticked dataset ID"
                      className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      <Copy className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void refreshDataset(d.projectId, d.datasetId);
                      }}
                      title="Refresh dataset"
                      className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      <RefreshCw className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void toggleFavourite({
                          kind: "dataset",
                          projectId: d.projectId,
                          datasetId: d.datasetId,
                        });
                      }}
                      title="Star dataset"
                      className={`rounded p-1 hover:bg-zinc-800 ${
                        isFav ? "text-amber-400" : "text-zinc-400"
                      }`}
                    >
                      <Star className={`h-3 w-3 ${isFav ? "fill-amber-400" : ""}`} />
                    </button>
                  </div>
                </div>
              );
            }

            // Resource row
            const r = row.resource;
            const isSelected =
              selectedResource?.projectId === r.projectId &&
              selectedResource?.datasetId === r.datasetId &&
              selectedResource?.resourceName === r.resourceName;
            const isFav = favKeySet.has(
              `${r.projectId}.${r.datasetId}.${r.resourceName}`
            );

            return (
              <div
                key={`res-${r.projectId}.${r.datasetId}.${r.resourceName}`}
                style={{ ...style, paddingLeft: 36 }}
                onClick={() =>
                  void selectResource({
                    projectId: r.projectId,
                    datasetId: r.datasetId,
                    resourceName: r.resourceName,
                    resourceType: r.resourceType,
                  })
                }
                onDoubleClick={() => {
                  window.dispatchEvent(
                    new CustomEvent("betterquery:insert-sql", {
                      detail: `\`${r.projectId}.${r.datasetId}.${r.resourceName}\``,
                    })
                  );
                }}
                className={`group flex cursor-pointer items-center justify-between gap-1 pr-2 text-xs ${
                  isSelected
                    ? "bg-sky-500/15 text-sky-100"
                    : "text-zinc-300 hover:bg-zinc-900/70"
                }`}
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <ResourceTypeIcon type={r.resourceType} />
                  <span className="truncate">{r.resourceName}</span>
                </div>

                <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void navigator.clipboard.writeText(
                        `\`${r.projectId}.${r.datasetId}.${r.resourceName}\``
                      );
                    }}
                    title="Copy backticked ID"
                    className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                  >
                    <Copy className="h-3 w-3" />
                  </button>
                  {r.resourceType !== "ROUTINE" && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void previewResource({
                          projectId: r.projectId,
                          datasetId: r.datasetId,
                          resourceName: r.resourceName,
                          resourceType: r.resourceType,
                        });
                      }}
                      title="Preview top 100 rows"
                      className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-emerald-300"
                    >
                      <Play className="h-3 w-3" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggleFavourite({
                        kind: mapResourceTypeToFavKind(r.resourceType),
                        projectId: r.projectId,
                        datasetId: r.datasetId,
                        resourceName: r.resourceName,
                      });
                    }}
                    title="Star item"
                    className={`rounded p-1 hover:bg-zinc-800 ${
                      isFav ? "text-amber-400" : "text-zinc-400"
                    }`}
                  >
                    <Star className={`h-3 w-3 ${isFav ? "fill-amber-400" : ""}`} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ResourceTypeIcon({ type }: { type: string }) {
  const upper = type.toUpperCase();
  if (upper === "DATASET") {
    return <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400" />;
  }
  if (upper === "VIEW" || upper === "MATERIALIZED_VIEW") {
    return <Eye className="h-3.5 w-3.5 shrink-0 text-violet-400" />;
  }
  if (upper === "ROUTINE") {
    return <FunctionSquare className="h-3.5 w-3.5 shrink-0 text-pink-400" />;
  }
  return <Table2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />;
}
