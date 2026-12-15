import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Braces,
  Camera,
  ChevronDown,
  ChevronRight,
  Code2,
  Columns3,
  Copy,
  Database,
  Eye,
  FileCode2,
  Folder,
  FolderOpen,
  FunctionSquare,
  Globe,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Star,
  Table2,
  TerminalSquare,
  Type,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  clearActiveDragPayload,
  startBetterQueryDrag,
} from "../../lib/drag-payload";
import { buildColumnSelectQuery } from "../../lib/context-menu-utils";
import {
  buildVisibleColumnRows,
  makeResourceKey,
  type VisibleColumnRow,
} from "../../lib/explorer-column-tree";
import {
  buildFilteredTreeRows,
  type FilteredTreeRow,
} from "../../lib/explorer-filter-tree";
import { filterDiscoveredProjects } from "../../lib/project-picker";
import { formatBytes } from "../../lib/format";
import {
  mapResourceTypeToFavKind,
  type ResourceSchemaBucket,
  type SelectedResourceTarget,
  useExplorerStore,
} from "../../store/useExplorerStore";
import { useAuthStore } from "../../store/useAuthStore";
import { useEdaStore } from "../../store/useEdaStore";
import { useToastStore } from "../../store/useToastStore";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import type {
  CachedDatasetSummary,
  CachedProjectSummary,
  CachedResourceSummary,
} from "../../types/ipc";
import { ContextMenu, type ContextMenuState } from "../ui/ContextMenu";
import { openUploadDataModal } from "../upload/UploadDataModal";
import {
  buildExplorerContextMenuItems,
  type ExplorerContextTarget,
} from "./explorer-context-menu";

type SchemaChildRow =
  | {
      kind: "column";
      resource: SelectedResourceTarget;
      resourceKey: string;
      colRow: VisibleColumnRow;
    }
  | {
      kind: "schema_status";
      key: string;
      resource: SelectedResourceTarget;
      status: "loading" | "error" | "empty";
      message: string;
    };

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
  | { kind: "loading_placeholder"; key: string; depth: number; label: string }
  | SchemaChildRow;

type FilteredVirtualRow = FilteredTreeRow | SchemaChildRow;

const ROW_HEIGHT = 27;

function appendExpandedResourceRows(
  rows: { push: (item: SchemaChildRow) => unknown },
  target: SelectedResourceTarget,
  expandedResources: Record<string, boolean>,
  expandedColumnPaths: Record<string, boolean>,
  schemasByResource: Record<string, ResourceSchemaBucket>
): void {
  const resKey = makeResourceKey(
    target.projectId,
    target.datasetId,
    target.resourceName
  );
  if (!expandedResources[resKey]) return;

  const bucket = schemasByResource[resKey];
  if (!bucket || (bucket.loading && !bucket.detail)) {
    rows.push({
      kind: "schema_status",
      key: `col-loading:${resKey}`,
      resource: target,
      status: "loading",
      message: "Loading columns...",
    });
    return;
  }

  if (bucket.error && !bucket.detail) {
    rows.push({
      kind: "schema_status",
      key: `col-error:${resKey}`,
      resource: target,
      status: "error",
      message: bucket.error,
    });
    return;
  }

  const cols = bucket.detail?.columns ?? [];
  const visibleCols = buildVisibleColumnRows(
    cols,
    resKey,
    expandedColumnPaths
  );
  if (visibleCols.length === 0) {
    rows.push({
      kind: "schema_status",
      key: `col-empty:${resKey}`,
      resource: target,
      status: "empty",
      message: "No columns found",
    });
    return;
  }

  for (const colRow of visibleCols) {
    rows.push({
      kind: "column",
      resource: target,
      resourceKey: resKey,
      colRow,
    });
  }
}

function buildResourceTooltip(
  fqn: string,
  bucket: ResourceSchemaBucket | undefined,
  summary?: CachedResourceSummary
): string {
  const res = bucket?.detail?.resource ?? summary;
  if (!res) return fqn;

  const parts: string[] = [`${fqn} (${res.resourceType})`];
  if (res.numRows !== null) {
    parts.push(`${res.numRows.toLocaleString()} rows`);
  }
  if (res.numBytes !== null) {
    parts.push(formatBytes(res.numBytes));
  }
  if (res.partitioningInfo) {
    parts.push(`Part: ${res.partitioningInfo}`);
  }
  if (res.clusteringFields.length > 0) {
    parts.push(`Cluster: ${res.clusteringFields.join(", ")}`);
  }
  return parts.join(" · ");
}

export function ResourceTree() {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [collapsedFilterGroups, setCollapsedFilterGroups] = useState<
    Record<string, boolean>
  >({});
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const { createTab } = useWorkspaceStore();
  const { profile } = useAuthStore();
  const { showToast } = useToastStore();
  const billingProjectId = profile?.billingProjectId?.trim() ?? "";

  const {
    projects,
    discoveredProjects,
    expandedProjects,
    expandedDatasets,
    expandedResources,
    expandedColumnPaths,
    datasetsByProject,
    resourcesByDataset,
    schemasByResource,
    favourites,
    selectedResource,
    sidebarFilter,
    sidebarSearchHits,
    searchAllProjects,
    sidebarSearchingRemote,
    setSearchAllProjects,
    addProjects,
    toggleProject,
    toggleDataset,
    toggleResource,
    loadResourceSchema,
    toggleColumnPath,
    loadDatasets,
    loadResources,
    refreshProject,
    refreshDataset,
    removeProject,
    openObjectInspector,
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
          appendExpandedResourceRows(
            rows,
            {
              projectId: resource.projectId,
              datasetId: resource.datasetId,
              resourceName: resource.resourceName,
              resourceType: resource.resourceType,
            },
            expandedResources,
            expandedColumnPaths,
            schemasByResource
          );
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
    expandedResources,
    expandedColumnPaths,
    datasetsByProject,
    resourcesByDataset,
    schemasByResource,
  ]);

  const configuredProjectIds = useMemo(
    () => new Set(projects.map((p) => p.projectId)),
    [projects]
  );

  const matchingUnaddedProjectIds = useMemo(() => {
    if (!searchAllProjects || !sidebarFilter.trim()) return [];
    return filterDiscoveredProjects(
      discoveredProjects,
      sidebarFilter,
      configuredProjectIds,
      "unadded"
    )
      .slice(0, 15)
      .map((p) => p.projectId);
  }, [searchAllProjects, sidebarFilter, discoveredProjects, configuredProjectIds]);

  const filteredTreeRows = useMemo<FilteredVirtualRow[]>(() => {
    const baseRows = buildFilteredTreeRows(
      sidebarSearchHits,
      collapsedFilterGroups,
      matchingUnaddedProjectIds
    );
    const expanded: FilteredVirtualRow[] = [];
    for (const row of baseRows) {
      expanded.push(row);
      if (row.kind === "filtered_resource") {
        appendExpandedResourceRows(
          expanded,
          {
            projectId: row.hit.projectId,
            datasetId: row.hit.datasetId,
            resourceName: row.hit.resourceName,
            resourceType: row.hit.resourceType,
          },
          expandedResources,
          expandedColumnPaths,
          schemasByResource
        );
      }
    }
    return expanded;
  }, [
    sidebarSearchHits,
    collapsedFilterGroups,
    matchingUnaddedProjectIds,
    expandedResources,
    expandedColumnPaths,
    schemasByResource,
  ]);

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

  const openExplorerMenu = (
    e: React.MouseEvent,
    target: ExplorerContextTarget
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: buildExplorerContextMenuItems(target, {
        previewResource,
        selectResource,
        createTab,
        refreshProject,
        refreshDataset,
        removeProject: async (pid) => {
          await removeProject(pid);
          showToast(`Removed ${pid} from Explorer`, "success");
        },
        inspectObject: (objTarget) => {
          void openObjectInspector(objTarget);
        },
        openEda: (edaTarget) => {
          void useEdaStore
            .getState()
            .openForTable(
              edaTarget.projectId,
              edaTarget.datasetId,
              edaTarget.resourceName,
              edaTarget.resourceType
            );
        },
        uploadToDataset: (projectId, datasetId) => {
          openUploadDataModal({
            destinationKind: "permanent",
            projectId,
            datasetId,
          });
        },
        uploadToTable: (projectId, datasetId, tableId) => {
          openUploadDataModal({
            destinationKind: "permanent",
            projectId,
            datasetId,
            tableId,
            writeDisposition: "WRITE_APPEND",
          });
        },
        toggleFavourite,
        copyText: async (text, label) => {
          await navigator.clipboard.writeText(text);
          showToast(label, "success");
        },
        insertSql: (snippet) => {
          window.dispatchEvent(
            new CustomEvent("betterquery:insert-sql", { detail: snippet })
          );
        },
      }),
    });
  };

  const openColumnContextMenu = (
    e: React.MouseEvent,
    resource: SelectedResourceTarget,
    colRow: VisibleColumnRow
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const fqn = `\`${resource.projectId}.${resource.datasetId}.${resource.resourceName}\``;
    const colPath = colRow.column.columnPath;

    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { kind: "header", id: "hdr-col", label: colPath },
        {
          kind: "action",
          id: "copy-col-name",
          label: "Copy column name",
          icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
          onSelect: async () => {
            await navigator.clipboard.writeText(colPath);
            showToast("Copied column name", "success");
          },
        },
        {
          kind: "action",
          id: "insert-col-name",
          label: "Insert column at cursor",
          icon: <TerminalSquare className="h-3.5 w-3.5 text-zinc-400" />,
          onSelect: () => {
            window.dispatchEvent(
              new CustomEvent("betterquery:insert-sql", { detail: colPath })
            );
          },
        },
        {
          kind: "action",
          id: "copy-select-col",
          label: "Copy SELECT with column",
          icon: <Code2 className="h-3.5 w-3.5 text-sky-400" />,
          onSelect: async () => {
            await navigator.clipboard.writeText(
              buildColumnSelectQuery(fqn, colPath)
            );
            showToast("Copied SELECT query", "success");
          },
        },
        {
          kind: "action",
          id: "copy-col-type",
          label: "Copy column type",
          icon: <Type className="h-3.5 w-3.5 text-zinc-400" />,
          onSelect: async () => {
            await navigator.clipboard.writeText(colRow.typeLabel);
            showToast("Copied column type", "success");
          },
        },
      ],
    });
  };

  const renderInlineSchemaRow = (
    row: SchemaChildRow,
    style: React.CSSProperties
  ) => {
    if (row.kind === "schema_status") {
      if (row.status === "error") {
        return (
          <div
            key={row.key}
            style={{ ...style, paddingLeft: 50 }}
            onClick={() => void loadResourceSchema(row.resource, true)}
            title="Click to retry loading columns"
            className="flex cursor-pointer items-center gap-1.5 pr-2 text-[11px] text-rose-400 hover:bg-zinc-900/60"
          >
            <RefreshCw className="h-3 w-3 shrink-0" />
            <span className="truncate">{row.message}</span>
          </div>
        );
      }

      return (
        <div
          key={row.key}
          style={{ ...style, paddingLeft: 50 }}
          className="flex items-center gap-1.5 pr-2 text-[11px] italic text-zinc-500"
        >
          {row.status === "loading" && (
            <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
          )}
          <span className="truncate">{row.message}</span>
        </div>
      );
    }

    const { colRow, resource, resourceKey } = row;
    const colTooltip = [
      `${colRow.column.columnPath} · ${colRow.typeLabel}`,
      colRow.column.mode ? `(${colRow.column.mode})` : null,
      colRow.column.description ? `\n${colRow.column.description}` : null,
    ]
      .filter(Boolean)
      .join(" ");

    return (
      <div
        key={`col:${resourceKey}:${colRow.column.columnPath}`}
        draggable
        onDragStart={(e) => {
          e.stopPropagation();
          startBetterQueryDrag(e.dataTransfer, {
            type: "explorer-object",
            insertText: colRow.column.columnPath,
            label: colRow.column.columnPath,
          });
        }}
        onDragEnd={() => clearActiveDragPayload()}
        style={{ ...style, paddingLeft: 50 + colRow.depth * 14 }}
        title={colTooltip}
        onClick={() => {
          if (colRow.hasChildren) {
            toggleColumnPath(resourceKey, colRow.column.columnPath);
          }
        }}
        onDoubleClick={() => {
          if (!colRow.hasChildren) {
            window.dispatchEvent(
              new CustomEvent("betterquery:insert-sql", {
                detail: colRow.column.columnPath,
              })
            );
          }
        }}
        onContextMenu={(e) => openColumnContextMenu(e, resource, colRow)}
        className={`flex items-center justify-between gap-2 pr-2 font-mono-code text-[11px] text-zinc-300 hover:bg-zinc-900/70 ${
          colRow.hasChildren ? "cursor-pointer" : "cursor-default"
        }`}
      >
        <div className="flex min-w-0 items-center gap-1">
          {colRow.hasChildren ? (
            colRow.expanded ? (
              <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />
            )
          ) : (
            <span className="w-3 shrink-0" />
          )}

          {colRow.isRecord ? (
            <Braces className="h-3 w-3 shrink-0 text-amber-400" />
          ) : (
            <Columns3 className="h-3 w-3 shrink-0 text-zinc-500" />
          )}

          <span className="truncate text-zinc-200">{colRow.displayName}</span>
        </div>

        <span className="shrink-0 text-[10px] text-zinc-500">
          {colRow.typeLabel}
        </span>
      </div>
    );
  };

  const renderResourceRow = (params: {
    key: string;
    style: React.CSSProperties;
    paddingLeft: number;
    target: SelectedResourceTarget;
    fqn: string;
    summary?: CachedResourceSummary;
  }) => {
    const { key, style, paddingLeft, target, fqn, summary } = params;
    const resKey = makeResourceKey(
      target.projectId,
      target.datasetId,
      target.resourceName
    );
    const isExpanded = Boolean(expandedResources[resKey]);
    const schemaBucket = schemasByResource[resKey];
    const isSelected =
      selectedResource?.projectId === target.projectId &&
      selectedResource?.datasetId === target.datasetId &&
      selectedResource?.resourceName === target.resourceName;
    const isFav = favKeySet.has(resKey);
    const favKind = mapResourceTypeToFavKind(target.resourceType);
    const backticked = `\`${fqn}\``;

    return (
      <div
        key={key}
        draggable
        onDragStart={(e) => {
          e.stopPropagation();
          startBetterQueryDrag(e.dataTransfer, {
            type: "explorer-object",
            insertText: backticked,
            label: target.resourceName,
          });
        }}
        onDragEnd={() => clearActiveDragPayload()}
        style={{ ...style, paddingLeft }}
        title={buildResourceTooltip(fqn, schemaBucket, summary)}
        onClick={() => void toggleResource(target)}
        onDoubleClick={() => {
          window.dispatchEvent(
            new CustomEvent("betterquery:insert-sql", {
              detail: backticked,
            })
          );
        }}
        onContextMenu={(e) =>
          openExplorerMenu(e, {
            kind: "resource",
            projectId: target.projectId,
            datasetId: target.datasetId,
            resourceName: target.resourceName,
            resourceType: target.resourceType,
            isFav,
          })
        }
        className={`group flex cursor-pointer items-center justify-between gap-1 pr-2 text-xs ${
          isSelected
            ? "bg-sky-500/15 text-sky-100"
            : "text-zinc-300 hover:bg-zinc-900/70"
        }`}
      >
        <div className="flex min-w-0 items-center gap-1">
          {schemaBucket?.loading ? (
            <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
          ) : isExpanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          )}
          <ResourceTypeIcon type={target.resourceType} />
          <span className="truncate">{target.resourceName}</span>
        </div>

        <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
          {isExpanded && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void loadResourceSchema(target, true);
              }}
              title="Refresh columns from BigQuery"
              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            >
              <RefreshCw
                className={`h-3 w-3 ${schemaBucket?.loading ? "animate-spin" : ""}`}
              />
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void navigator.clipboard.writeText(backticked);
              showToast("Copied backticked ID", "success");
            }}
            title="Copy backticked ID"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <Copy className="h-3 w-3" />
          </button>
          {target.resourceType !== "ROUTINE" && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void previewResource(target);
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
                projectId: target.projectId,
                datasetId: target.datasetId,
                resourceName: target.resourceName,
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
  };

  if (isFiltering) {
    return (
      <>
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto">
          {filteredTreeRows.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-3 py-6 text-center text-xs text-zinc-500">
              {sidebarSearchingRemote ? (
                <div className="flex items-center gap-2 text-zinc-400">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                  <span>Searching all projects...</span>
                </div>
              ) : !searchAllProjects ? (
                <>
                  <span>
                    No matches in Explorer projects for &quot;{sidebarFilter}&quot;.
                  </span>
                  <button
                    type="button"
                    onClick={() => setSearchAllProjects(true)}
                    className="rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-sky-400 hover:border-zinc-700 hover:text-sky-300"
                  >
                    Search across all projects
                  </button>
                </>
              ) : (
                <span>
                  No matches across all projects for &quot;{sidebarFilter}&quot;.
                </span>
              )}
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

                if (row.kind === "column" || row.kind === "schema_status") {
                  return renderInlineSchemaRow(row, style);
                }

                if (row.kind === "filtered_project") {
                  const isFav = favKeySet.has(`${row.projectId}..`);
                  const isInExplorer = configuredProjectIds.has(row.projectId);
                  return (
                    <div
                      key={`fp:${row.projectId}`}
                      draggable
                      onDragStart={(e) => {
                        e.stopPropagation();
                        startBetterQueryDrag(e.dataTransfer, {
                          type: "explorer-object",
                          insertText: `\`${row.projectId}\``,
                          label: row.projectId,
                        });
                      }}
                      onDragEnd={() => clearActiveDragPayload()}
                      style={style}
                      onClick={() => toggleFilterGroup(`p:${row.projectId}`)}
                      onContextMenu={(e) =>
                        openExplorerMenu(e, {
                          kind: "project",
                          projectId: row.projectId,
                          isFav,
                          canRemove: isInExplorer && row.projectId !== billingProjectId,
                        })
                      }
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
                        {row.matchCount > 0 && (
                          <span className="shrink-0 text-[10px] text-zinc-500">
                            ({row.matchCount})
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-0.5">
                        {!isInExplorer && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void addProjects([row.projectId], true)
                                .then(() => {
                                  showToast(
                                    `Added ${row.projectId} to Explorer`,
                                    "success"
                                  );
                                })
                                .catch((err) => {
                                  showToast(
                                    err instanceof Error ? err.message : String(err),
                                    "error"
                                  );
                                });
                            }}
                            title="Add project to Explorer"
                            className="inline-flex items-center gap-0.5 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300 hover:bg-sky-500/25"
                          >
                            <Plus className="h-2.5 w-2.5" />
                            Add
                          </button>
                        )}
                        <div className="hidden items-center gap-0.5 group-hover:flex">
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
                    </div>
                  );
                }

                if (row.kind === "filtered_dataset") {
                  const isFav = favKeySet.has(`${row.projectId}.${row.datasetId}.`);
                  return (
                    <div
                      key={`fd:${row.projectId}.${row.datasetId}`}
                      draggable
                      onDragStart={(e) => {
                        e.stopPropagation();
                        startBetterQueryDrag(e.dataTransfer, {
                          type: "explorer-object",
                          insertText: `\`${row.projectId}.${row.datasetId}\``,
                          label: `${row.projectId}.${row.datasetId}`,
                        });
                      }}
                      onDragEnd={() => clearActiveDragPayload()}
                      style={{ ...style, paddingLeft: 18 }}
                      onClick={() =>
                        toggleFilterGroup(`d:${row.projectId}.${row.datasetId}`)
                      }
                      onContextMenu={(e) =>
                        openExplorerMenu(e, {
                          kind: "dataset",
                          projectId: row.projectId,
                          datasetId: row.datasetId,
                          isFav,
                        })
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
                return renderResourceRow({
                  key: `fr:${hit.resourceType}:${hit.fqn}`,
                  style,
                  paddingLeft: 34,
                  fqn: hit.fqn,
                  target: {
                    projectId: hit.projectId,
                    datasetId: hit.datasetId,
                    resourceName: hit.resourceName,
                    resourceType: hit.resourceType,
                  },
                });
              })}
            </div>
          )}
        </div>
        <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
      </>
    );
  }

  return (
    <>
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

              if (row.kind === "column" || row.kind === "schema_status") {
                return renderInlineSchemaRow(row, style);
              }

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
                    draggable
                    onDragStart={(e) => {
                      e.stopPropagation();
                      startBetterQueryDrag(e.dataTransfer, {
                        type: "explorer-object",
                        insertText: `\`${p.projectId}\``,
                        label: p.projectId,
                      });
                    }}
                    onDragEnd={() => clearActiveDragPayload()}
                    style={style}
                    onClick={() => void toggleProject(p.projectId)}
                    onContextMenu={(e) =>
                      openExplorerMenu(e, {
                        kind: "project",
                        projectId: p.projectId,
                        isFav,
                        canRemove: p.projectId !== billingProjectId,
                      })
                    }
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
                    draggable
                    onDragStart={(e) => {
                      e.stopPropagation();
                      startBetterQueryDrag(e.dataTransfer, {
                        type: "explorer-object",
                        insertText: `\`${key}\``,
                        label: key,
                      });
                    }}
                    onDragEnd={() => clearActiveDragPayload()}
                    style={{ ...style, paddingLeft: 18 }}
                    onClick={() => void toggleDataset(d.projectId, d.datasetId)}
                    onContextMenu={(e) =>
                      openExplorerMenu(e, {
                        kind: "dataset",
                        projectId: d.projectId,
                        datasetId: d.datasetId,
                        isFav,
                      })
                    }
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

              const r = row.resource;
              const fqn = `${r.projectId}.${r.datasetId}.${r.resourceName}`;
              return renderResourceRow({
                key: `res-${fqn}`,
                style,
                paddingLeft: 34,
                fqn,
                summary: r,
                target: {
                  projectId: r.projectId,
                  datasetId: r.datasetId,
                  resourceName: r.resourceName,
                  resourceType: r.resourceType,
                },
              });
            })}
          </div>
        )}
      </div>
      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </>
  );
}

export function ResourceTypeIcon({
  type,
  open = false,
}: {
  type: string;
  open?: boolean;
}) {
  const upper = type.toUpperCase();
  if (upper === "PROJECT") {
    return <Database className="h-3.5 w-3.5 shrink-0 text-sky-400" />;
  }
  if (upper === "DATASET") {
    return open ? (
      <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400" />
    ) : (
      <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400" />
    );
  }
  if (upper === "VIEW") {
    return <Eye className="h-3.5 w-3.5 shrink-0 text-violet-400" />;
  }
  if (upper === "MATERIALIZED_VIEW") {
    return <Layers className="h-3.5 w-3.5 shrink-0 text-purple-400" />;
  }
  if (upper === "EXTERNAL") {
    return <Globe className="h-3.5 w-3.5 shrink-0 text-cyan-400" />;
  }
  if (upper === "SNAPSHOT") {
    return <Camera className="h-3.5 w-3.5 shrink-0 text-teal-400" />;
  }
  if (upper === "ROUTINE") {
    return <FunctionSquare className="h-3.5 w-3.5 shrink-0 text-pink-400" />;
  }
  if (upper === "QUERY") {
    return <FileCode2 className="h-3.5 w-3.5 shrink-0 text-sky-400" />;
  }
  return <Table2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />;
}
