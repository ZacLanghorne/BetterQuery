import {
  BarChart3,
  Code2,
  Copy,
  EyeOff,
  FilePlus2,
  Play,
  RefreshCw,
  Star,
  TableProperties,
  TerminalSquare,
  Upload,
} from "lucide-react";
import { buildSelectQueryForResource } from "../../lib/context-menu-utils";
import { mapResourceTypeToFavKind } from "../../store/useExplorerStore";
import type { SelectedResourceTarget } from "../../store/useExplorerStore";
import type { FavouriteKind, ObjectInspectorTarget } from "../../types/ipc";
import type { ContextMenuItem } from "../ui/ContextMenu";

export type ExplorerContextTarget =
  | { kind: "project"; projectId: string; isFav: boolean; canRemove?: boolean }
  | { kind: "dataset"; projectId: string; datasetId: string; isFav: boolean }
  | {
      kind: "resource";
      projectId: string;
      datasetId: string;
      resourceName: string;
      resourceType: string;
      isFav: boolean;
    };

export interface ExplorerContextDeps {
  previewResource: (target: SelectedResourceTarget) => Promise<void>;
  selectResource: (
    target: SelectedResourceTarget,
    forceRefresh?: boolean
  ) => Promise<void>;
  createTab: (initialSql?: string, title?: string) => Promise<string>;
  refreshProject: (projectId: string) => Promise<void>;
  refreshDataset: (projectId: string, datasetId: string) => Promise<void>;
  removeProject?: (projectId: string) => Promise<void>;
  inspectObject?: (target: ObjectInspectorTarget) => void;
  openEda?: (target: {
    projectId: string;
    datasetId: string;
    resourceName: string;
    resourceType: string;
  }) => void;
  uploadToDataset?: (projectId: string, datasetId: string) => void;
  uploadToTable?: (projectId: string, datasetId: string, tableId: string) => void;
  toggleFavourite: (input: {
    kind: FavouriteKind;
    projectId: string;
    datasetId?: string | null;
    resourceName?: string | null;
  }) => Promise<void>;
  copyText: (text: string, label: string) => Promise<void>;
  insertSql: (snippet: string) => void;
}

function resourceCopyIdLabel(resourceType: string): string {
  const upper = resourceType.toUpperCase();
  if (upper === "VIEW" || upper === "MATERIALIZED_VIEW") return "Copy view ID";
  if (upper === "ROUTINE") return "Copy routine ID";
  return "Copy table ID";
}

/** Builds context-sensitive actions for BigQuery Explorer and Favourites rows. */
export function buildExplorerContextMenuItems(
  target: ExplorerContextTarget,
  deps: ExplorerContextDeps
): ContextMenuItem[] {
  if (target.kind === "project") {
    const fqn = `\`${target.projectId}\``;
    const projectItems: ContextMenuItem[] = [
      { kind: "header", id: "hdr-proj", label: target.projectId },
      {
        kind: "action",
        id: "copy-project-id",
        label: "Copy project ID",
        icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
        onSelect: () => deps.copyText(fqn, "Copied project ID"),
      },
      {
        kind: "action",
        id: "refresh-project",
        label: "Refresh project metadata",
        icon: <RefreshCw className="h-3.5 w-3.5 text-sky-400" />,
        onSelect: () => deps.refreshProject(target.projectId),
      },
      { kind: "separator", id: "sep-proj" },
      {
        kind: "action",
        id: "fav-project",
        label: target.isFav ? "Remove from Favourites" : "Add to Favourites",
        icon: (
          <Star
            className={`h-3.5 w-3.5 ${
              target.isFav ? "fill-amber-400 text-amber-400" : "text-zinc-400"
            }`}
          />
        ),
        onSelect: () =>
          deps.toggleFavourite({
            kind: "project",
            projectId: target.projectId,
          }),
      },
    ];

    if (target.canRemove && deps.removeProject) {
      const removeFn = deps.removeProject;
      projectItems.push({
        kind: "action",
        id: "remove-project",
        label: "Remove from Explorer",
        danger: true,
        icon: <EyeOff className="h-3.5 w-3.5" />,
        onSelect: () => removeFn(target.projectId),
      });
    }

    return projectItems;
  }

  if (target.kind === "dataset") {
    const fqn = `\`${target.projectId}.${target.datasetId}\``;
    return [
      { kind: "header", id: "hdr-ds", label: target.datasetId },
      {
        kind: "action",
        id: "copy-dataset-id",
        label: "Copy dataset ID",
        icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
        onSelect: () => deps.copyText(fqn, "Copied dataset ID"),
      },
      {
        kind: "action",
        id: "insert-dataset-id",
        label: "Insert ID at cursor",
        icon: <TerminalSquare className="h-3.5 w-3.5 text-zinc-400" />,
        onSelect: () => deps.insertSql(fqn),
      },
      {
        kind: "action",
        id: "refresh-dataset",
        label: "Refresh dataset",
        icon: <RefreshCw className="h-3.5 w-3.5 text-sky-400" />,
        onSelect: () => deps.refreshDataset(target.projectId, target.datasetId),
      },
      ...(deps.uploadToDataset
        ? [
            {
              kind: "action" as const,
              id: "upload-to-dataset",
              label: "Upload Data to Dataset...",
              icon: <Upload className="h-3.5 w-3.5 text-sky-400" />,
              onSelect: () =>
                deps.uploadToDataset?.(target.projectId, target.datasetId),
            },
          ]
        : []),
      { kind: "separator", id: "sep-ds" },
      {
        kind: "action",
        id: "fav-dataset",
        label: target.isFav ? "Remove from Favourites" : "Add to Favourites",
        icon: (
          <Star
            className={`h-3.5 w-3.5 ${
              target.isFav ? "fill-amber-400 text-amber-400" : "text-zinc-400"
            }`}
          />
        ),
        onSelect: () =>
          deps.toggleFavourite({
            kind: "dataset",
            projectId: target.projectId,
            datasetId: target.datasetId,
          }),
      },
    ];
  }

  const resTarget: SelectedResourceTarget = {
    projectId: target.projectId,
    datasetId: target.datasetId,
    resourceName: target.resourceName,
    resourceType: target.resourceType,
  };
  const fqn = `\`${target.projectId}.${target.datasetId}.${target.resourceName}\``;
  const querySql = buildSelectQueryForResource(
    target.projectId,
    target.datasetId,
    target.resourceName,
    target.resourceType
  );
  const favKind = mapResourceTypeToFavKind(target.resourceType);
  const isRoutine = target.resourceType.toUpperCase() === "ROUTINE";

  const items: ContextMenuItem[] = [
    { kind: "header", id: "hdr-res", label: target.resourceName },
  ];

  if (deps.inspectObject) {
    const inspectFn = deps.inspectObject;
    items.push({
      kind: "action",
      id: "inspect-object",
      label: "Inspect Object Details",
      icon: <TableProperties className="h-3.5 w-3.5 text-sky-400" />,
      onSelect: () =>
        inspectFn({
          projectId: target.projectId,
          datasetId: target.datasetId,
          resourceName: target.resourceName,
          resourceType: target.resourceType,
        }),
    });
  }

  if (isRoutine) {
    items.push({
      kind: "action",
      id: "refresh-columns",
      label: "Refresh columns",
      icon: <RefreshCw className="h-3.5 w-3.5 text-pink-400" />,
      onSelect: () => deps.selectResource(resTarget, true),
    });
  } else {
    items.push(
      {
        kind: "action",
        id: "preview-rows",
        label: "Preview top 100 rows",
        icon: <Play className="h-3.5 w-3.5 text-emerald-400" />,
        onSelect: () => deps.previewResource(resTarget),
      },
      ...(deps.openEda
        ? [
            {
              kind: "action" as const,
              id: "explore-eda",
              label: "Explore Data (EDA)",
              icon: <BarChart3 className="h-3.5 w-3.5 text-sky-400" />,
              onSelect: () =>
                deps.openEda?.({
                  projectId: target.projectId,
                  datasetId: target.datasetId,
                  resourceName: target.resourceName,
                  resourceType: target.resourceType,
                }),
            },
          ]
        : []),
      {
        kind: "action",
        id: "open-select-tab",
        label: "Open SELECT query in new tab",
        icon: <FilePlus2 className="h-3.5 w-3.5 text-sky-400" />,
        onSelect: () => deps.createTab(querySql, target.resourceName),
      },
      {
        kind: "action",
        id: "refresh-columns",
        label: "Refresh columns",
        icon: <RefreshCw className="h-3.5 w-3.5 text-violet-400" />,
        onSelect: () => deps.selectResource(resTarget, true),
      },
      ...(target.resourceType.toUpperCase() === "TABLE" && deps.uploadToTable
        ? [
            {
              kind: "action" as const,
              id: "upload-to-table",
              label: "Append / Overwrite Data...",
              icon: <Upload className="h-3.5 w-3.5 text-sky-400" />,
              onSelect: () =>
                deps.uploadToTable?.(
                  target.projectId,
                  target.datasetId,
                  target.resourceName
                ),
            },
          ]
        : [])
    );
  }

  items.push(
    { kind: "separator", id: "sep-res-copy" },
    {
      kind: "action",
      id: "copy-resource-id",
      label: resourceCopyIdLabel(target.resourceType),
      icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
      onSelect: () => deps.copyText(fqn, "Copied backticked ID"),
    },
    {
      kind: "action",
      id: "copy-resource-query",
      label: "Copy query",
      icon: <Code2 className="h-3.5 w-3.5 text-zinc-400" />,
      onSelect: () => deps.copyText(querySql, "Copied SELECT query"),
    },
    {
      kind: "action",
      id: "insert-resource-id",
      label: "Insert ID at cursor",
      icon: <TerminalSquare className="h-3.5 w-3.5 text-zinc-400" />,
      onSelect: () => deps.insertSql(fqn),
    },
    { kind: "separator", id: "sep-res-fav" },
    {
      kind: "action",
      id: "fav-resource",
      label: target.isFav ? "Remove from Favourites" : "Add to Favourites",
      icon: (
        <Star
          className={`h-3.5 w-3.5 ${
            target.isFav ? "fill-amber-400 text-amber-400" : "text-zinc-400"
          }`}
        />
      ),
      onSelect: () =>
        deps.toggleFavourite({
          kind: favKind,
          projectId: target.projectId,
          datasetId: target.datasetId,
          resourceName: target.resourceName,
        }),
    }
  );

  return items;
}
