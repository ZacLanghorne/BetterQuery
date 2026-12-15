import { open, save } from "@tauri-apps/plugin-dialog";
import {
  Braces,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Code2,
  Columns3,
  Copy,
  Download,
  FilePlus2,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Loader2,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Star,
  TerminalSquare,
  Trash2,
  Type,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { buildColumnSelectQuery } from "../../lib/context-menu-utils";
import {
  BQ_DRAG_MIME,
  clearActiveDragPayload,
  getActiveDragPayload,
  readBetterQueryDrag,
  startBetterQueryDrag,
} from "../../lib/drag-payload";
import {
  buildVisibleColumnRows,
  makeColumnExpandKey,
  makeResourceKey,
  type VisibleColumnRow,
} from "../../lib/explorer-column-tree";
import {
  buildFavouriteFolderTree,
  type FavouriteFolderNode,
  filterFavouriteFolderTree,
  flattenFoldersWithDepth,
  isDescendantFolder,
  resolveFavouriteDisplay,
} from "../../lib/favourites-tree";
import { normalizeIpcError, tauriApi } from "../../lib/tauri-api";
import {
  mapResourceTypeToFavKind,
  type SelectedResourceTarget,
  useExplorerStore,
} from "../../store/useExplorerStore";
import { useEdaStore } from "../../store/useEdaStore";
import { useToastStore } from "../../store/useToastStore";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import type { FavouriteFolder, FavouriteItem } from "../../types/ipc";
import { ContextMenu, type ContextMenuState } from "../ui/ContextMenu";
import {
  buildExplorerContextMenuItems,
  type ExplorerContextTarget,
} from "./explorer-context-menu";
import { ResourceTypeIcon } from "./ResourceTree";
import {
  openEditQueryFavouriteModal,
  openNewQueryFavouriteModal,
} from "./SaveQueryFavouriteModal";

export function FavouritesSection() {
  const {
    favourites,
    favouriteFolders,
    favouritesFilter,
    setFavouritesFilter,
    datasetsByProject,
    resourcesByDataset,
    schemasByResource,
    toggleFavourite,
    deleteFavourite,
    renameFavourite,
    moveFavourite,
    createFavouriteFolder,
    renameFavouriteFolder,
    moveFavouriteFolder,
    deleteFavouriteFolder,
    loadDatasets,
    loadResources,
    loadResourceSchema,
    loadFavourites,
    selectResource,
    previewResource,
    openObjectInspector,
    refreshProject,
    refreshDataset,
  } = useExplorerStore();
  const { createTab } = useWorkspaceStore();
  const { showToast } = useToastStore();

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  // Scoped expansion state independent from ResourceTree below (folders default to collapsed)
  const [expandedFolders, setExpandedFolders] = useState<
    Record<string, boolean>
  >({});
  const [expandedNodes, setExpandedNodes] = useState<Record<string, boolean>>(
    {}
  );
  const [expandedColumnPaths, setExpandedColumnPaths] = useState<
    Record<string, boolean>
  >({});

  // Folder create & rename state (`creatingParentId` null = root, string = parent sub-folder)
  const [creatingParentId, setCreatingParentId] = useState<
    string | null | undefined
  >(undefined);
  const [newFolderName, setNewFolderName] = useState("");
  const [pendingMoveFavId, setPendingMoveFavId] = useState<string | null>(null);
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [editingFolderName, setEditingFolderName] = useState("");

  // Favourite custom name edit state
  const [editingFavId, setEditingFavId] = useState<string | null>(null);
  const [editingFavLabel, setEditingFavLabel] = useState("");
  const cancelEditRef = useRef(false);
  const newFolderInputRef = useRef<HTMLInputElement | null>(null);
  const editFolderInputRef = useRef<HTMLInputElement | null>(null);
  const editFavInputRef = useRef<HTMLInputElement | null>(null);

  // Drag & drop state
  const [draggedFavId, setDraggedFavId] = useState<string | null>(null);
  const [draggedFolderId, setDraggedFolderId] = useState<string | null>(null);
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null);

  useEffect(() => {
    if (creatingParentId !== undefined) {
      window.setTimeout(() => newFolderInputRef.current?.focus(), 0);
    }
  }, [creatingParentId]);

  useEffect(() => {
    if (editingFolderId) {
      window.setTimeout(() => {
        editFolderInputRef.current?.focus();
        editFolderInputRef.current?.select();
      }, 0);
    }
  }, [editingFolderId]);

  useEffect(() => {
    if (editingFavId) {
      window.setTimeout(() => {
        editFavInputRef.current?.focus();
        editFavInputRef.current?.select();
      }, 0);
    }
  }, [editingFavId]);

  const favKeySet = useMemo(() => {
    const s = new Set<string>();
    for (const f of favourites) {
      if (f.kind === "query") continue;
      s.add(`${f.projectId}.${f.datasetId ?? ""}.${f.resourceName ?? ""}`);
    }
    return s;
  }, [favourites]);

  const { rootFolders, unfiled } = useMemo(
    () => buildFavouriteFolderTree(favouriteFolders, favourites),
    [favouriteFolders, favourites]
  );

  const {
    rootFolders: filteredRootFolders,
    unfiled: filteredUnfiled,
    matchCount,
    isFiltered,
  } = useMemo(
    () => filterFavouriteFolderTree(rootFolders, unfiled, favouritesFilter),
    [rootFolders, unfiled, favouritesFilter]
  );

  const allFoldersCollapsed =
    favouriteFolders.length > 0 &&
    favouriteFolders.every((f) => !expandedFolders[f.id]);

  const toggleAllFolders = () => {
    if (allFoldersCollapsed) {
      const next: Record<string, boolean> = {};
      for (const f of favouriteFolders) {
        next[f.id] = true;
      }
      setExpandedFolders(next);
    } else {
      setExpandedFolders({});
    }
  };

  const flatFolderOptions = useMemo(
    () => flattenFoldersWithDepth(rootFolders),
    [rootFolders]
  );

  const explorerDeps = useMemo(
    () => ({
      previewResource,
      selectResource,
      createTab,
      refreshProject,
      refreshDataset,
      inspectObject: (objTarget: Parameters<typeof openObjectInspector>[0]) => {
        void openObjectInspector(objTarget);
      },
      openEda: (edaTarget: {
        projectId: string;
        datasetId: string;
        resourceName: string;
        resourceType: string;
      }) => {
        void useEdaStore
          .getState()
          .openForTable(
            edaTarget.projectId,
            edaTarget.datasetId,
            edaTarget.resourceName,
            edaTarget.resourceType
          );
      },
      toggleFavourite,
      copyText: async (text: string, label: string) => {
        await navigator.clipboard.writeText(text);
        showToast(label, "success");
      },
      insertSql: (snippet: string) => {
        window.dispatchEvent(
          new CustomEvent("betterquery:insert-sql", { detail: snippet })
        );
      },
    }),
    [
      createTab,
      openObjectInspector,
      previewResource,
      refreshDataset,
      refreshProject,
      selectResource,
      showToast,
      toggleFavourite,
    ]
  );

  const toggleProjectNode = async (nodeKey: string, projectId: string) => {
    const next = !expandedNodes[nodeKey];
    setExpandedNodes((prev) => ({ ...prev, [nodeKey]: next }));
    if (next && !datasetsByProject[projectId]) {
      await loadDatasets(projectId, false);
    }
  };

  const toggleDatasetNode = async (
    nodeKey: string,
    projectId: string,
    datasetId: string
  ) => {
    const next = !expandedNodes[nodeKey];
    setExpandedNodes((prev) => ({ ...prev, [nodeKey]: next }));
    if (!next) return;

    const dsKey = `${projectId}.${datasetId}`;
    const dsMeta = datasetsByProject[projectId]?.items.find(
      (d) => d.datasetId === datasetId
    );
    if (dsMeta && dsMeta.resourcesSyncedAt === null) {
      await refreshDataset(projectId, datasetId);
    } else if (!resourcesByDataset[dsKey]) {
      await loadResources(projectId, datasetId, false);
    }
  };

  const toggleResourceNode = async (
    nodeKey: string,
    target: SelectedResourceTarget
  ) => {
    const next = !expandedNodes[nodeKey];
    setExpandedNodes((prev) => ({ ...prev, [nodeKey]: next }));
    if (!next) return;

    const resKey = makeResourceKey(
      target.projectId,
      target.datasetId,
      target.resourceName
    );
    const bucket = schemasByResource[resKey];
    if (!bucket || (!bucket.detail && !bucket.loading) || bucket.error) {
      await loadResourceSchema(target, false);
    }
  };

  const toggleFavColumnPath = (scopeKey: string, columnPath: string) => {
    const key = makeColumnExpandKey(scopeKey, columnPath);
    setExpandedColumnPaths((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const startNewFolder = (parentId: string | null, moveFavId: string | null = null) => {
    cancelEditRef.current = false;
    if (parentId) {
      setExpandedFolders((prev) => ({ ...prev, [parentId]: true }));
    }
    setPendingMoveFavId(moveFavId);
    setCreatingParentId(parentId);
    setNewFolderName("");
  };

  const submitNewFolder = async () => {
    if (cancelEditRef.current) {
      cancelEditRef.current = false;
      return;
    }
    const name = newFolderName.trim();
    const parentId = creatingParentId ?? null;
    const moveTarget = pendingMoveFavId;
    setCreatingParentId(undefined);
    setNewFolderName("");
    setPendingMoveFavId(null);
    if (!name) return;

    try {
      const folder = await createFavouriteFolder(name, parentId);
      setExpandedFolders((prev) => ({ ...prev, [folder.id]: true }));
      if (parentId) {
        setExpandedFolders((prev) => ({ ...prev, [parentId]: true }));
      }
      if (moveTarget) {
        await moveFavourite(moveTarget, folder.id);
        showToast(`Moved to "${folder.name}"`, "success");
      }
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const submitRenameFolder = async (folderId: string) => {
    if (cancelEditRef.current) {
      cancelEditRef.current = false;
      return;
    }
    const name = editingFolderName.trim();
    setEditingFolderId(null);
    if (!name) return;

    try {
      await renameFavouriteFolder(folderId, name);
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const submitRenameFav = async (favId: string, fallbackName: string) => {
    if (cancelEditRef.current) {
      cancelEditRef.current = false;
      return;
    }
    const trimmed = editingFavLabel.trim();
    setEditingFavId(null);
    try {
      await renameFavourite(favId, trimmed.length > 0 ? trimmed : fallbackName);
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const canDropIntoFolder = (
    e: React.DragEvent,
    targetFolderId: string | null
  ): boolean => {
    const active = getActiveDragPayload();
    if (active?.type === "favourite") {
      return true;
    }
    if (active?.type === "favourite-folder") {
      return (
        active.folderId !== targetFolderId &&
        !isDescendantFolder(favouriteFolders, active.folderId, targetFolderId)
      );
    }
    if (draggedFavId) return true;
    if (draggedFolderId) {
      return (
        draggedFolderId !== targetFolderId &&
        !isDescendantFolder(favouriteFolders, draggedFolderId, targetFolderId)
      );
    }
    return e.dataTransfer.types.includes(BQ_DRAG_MIME);
  };

  const handleDropOnFolder = async (
    e: React.DragEvent,
    targetFolderId: string | null
  ) => {
    const payload = readBetterQueryDrag(e.dataTransfer);
    const favId =
      payload?.type === "favourite" ? payload.favId : draggedFavId;
    const folderId =
      payload?.type === "favourite-folder" ? payload.folderId : draggedFolderId;

    setDraggedFavId(null);
    setDraggedFolderId(null);
    setDragOverTarget(null);
    clearActiveDragPayload();

    if (favId) {
      e.preventDefault();
      e.stopPropagation();
      try {
        await moveFavourite(favId, targetFolderId);
        if (targetFolderId) {
          setExpandedFolders((prev) => ({ ...prev, [targetFolderId]: true }));
        }
      } catch (err) {
        showToast(String(err), "error");
      }
      return;
    }

    if (folderId) {
      if (
        folderId === targetFolderId ||
        isDescendantFolder(favouriteFolders, folderId, targetFolderId)
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      try {
        await moveFavouriteFolder(folderId, targetFolderId);
        if (targetFolderId) {
          setExpandedFolders((prev) => ({ ...prev, [targetFolderId]: true }));
        }
      } catch (err) {
        showToast(String(err), "error");
      }
    }
  };

  const openFolderContextMenu = (
    e: React.MouseEvent,
    folder: FavouriteFolder
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { kind: "header", id: "hdr-fav-folder", label: folder.name },
        {
          kind: "action",
          id: "folder-new-sub",
          label: "New sub-folder...",
          icon: <FolderPlus className="h-3.5 w-3.5 text-indigo-400" />,
          onSelect: () => startNewFolder(folder.id),
        },
        {
          kind: "action",
          id: "folder-rename",
          label: "Rename folder",
          icon: <Pencil className="h-3.5 w-3.5 text-zinc-400" />,
          onSelect: () => {
            cancelEditRef.current = false;
            setEditingFolderId(folder.id);
            setEditingFolderName(folder.name);
          },
        },
        {
          kind: "action",
          id: "folder-move",
          label: "Move folder to",
          icon: <FolderInput className="h-3.5 w-3.5 text-sky-400" />,
          children: [
            {
              kind: "action",
              id: "fmove-root",
              label: "Top Level (Root)",
              icon:
                folder.parentId === null ? (
                  <Check className="h-3.5 w-3.5 text-sky-400" />
                ) : undefined,
              onSelect: () => moveFavouriteFolder(folder.id, null),
            },
            ...flatFolderOptions
              .filter(
                (opt) =>
                  !isDescendantFolder(
                    favouriteFolders,
                    folder.id,
                    opt.folder.id
                  )
              )
              .map((opt) => ({
                kind: "action" as const,
                id: `fmove-${opt.folder.id}`,
                label: opt.displayPath,
                icon:
                  folder.parentId === opt.folder.id ? (
                    <Check className="h-3.5 w-3.5 text-sky-400" />
                  ) : (
                    <Folder className="h-3.5 w-3.5 text-indigo-400" />
                  ),
                onSelect: async () => {
                  await moveFavouriteFolder(folder.id, opt.folder.id);
                  setExpandedFolders((prev) => ({
                    ...prev,
                    [opt.folder.id]: true,
                  }));
                },
              })),
          ],
        },
        { kind: "separator", id: "sep-folder-del" },
        {
          kind: "action",
          id: "folder-delete",
          label: "Delete folder (keep items)",
          danger: true,
          icon: <Trash2 className="h-3.5 w-3.5 text-rose-400" />,
          onSelect: async () => {
            await deleteFavouriteFolder(folder.id);
            showToast(`Deleted folder "${folder.name}"`, "info");
          },
        },
      ],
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
        { kind: "header", id: "hdr-fav-col", label: colPath },
        {
          kind: "action",
          id: "fav-copy-col-name",
          label: "Copy column name",
          icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
          onSelect: async () => {
            await navigator.clipboard.writeText(colPath);
            showToast("Copied column name", "success");
          },
        },
        {
          kind: "action",
          id: "fav-insert-col-name",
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
          id: "fav-copy-select-col",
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
          id: "fav-copy-col-type",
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

  const openResourceContextMenu = (
    e: React.MouseEvent,
    target: SelectedResourceTarget
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const isFav = favKeySet.has(
      `${target.projectId}.${target.datasetId}.${target.resourceName}`
    );
    const explorerTarget: ExplorerContextTarget = {
      kind: "resource",
      projectId: target.projectId,
      datasetId: target.datasetId,
      resourceName: target.resourceName,
      resourceType: target.resourceType,
      isFav,
    };
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: buildExplorerContextMenuItems(explorerTarget, explorerDeps),
    });
  };

  const buildFavouriteManagementMenuItems = (
    fav: FavouriteItem
  ): ContextMenuState["items"] => {
    const info = resolveFavouriteDisplay(fav);
    const isQuery = fav.kind === "query";
    return [
      { kind: "header", id: "hdr-fav-item", label: info.primaryName },
      {
        kind: "action",
        id: "fav-rename",
        label: "Rename favourite",
        icon: <Pencil className="h-3.5 w-3.5 text-sky-400" />,
        onSelect: () => {
          cancelEditRef.current = false;
          setEditingFavId(fav.id);
          setEditingFavLabel(fav.label?.trim() || info.defaultName);
        },
      },
      ...(info.hasCustomLabel && !isQuery
        ? [
            {
              kind: "action" as const,
              id: "fav-reset-name",
              label: "Reset custom name",
              icon: <RotateCcw className="h-3.5 w-3.5 text-zinc-400" />,
              onSelect: () => renameFavourite(fav.id, null),
            },
          ]
        : []),
      {
        kind: "action",
        id: "fav-move-folder",
        label: "Move to folder",
        icon: <FolderInput className="h-3.5 w-3.5 text-indigo-400" />,
        children: [
          {
            kind: "action",
            id: "move-root",
            label: "No folder (Root)",
            icon:
              fav.folderId === null ? (
                <Check className="h-3.5 w-3.5 text-sky-400" />
              ) : undefined,
            onSelect: () => moveFavourite(fav.id, null),
          },
          ...flatFolderOptions.map((opt) => ({
            kind: "action" as const,
            id: `move-folder-${opt.folder.id}`,
            label: opt.displayPath,
            icon:
              fav.folderId === opt.folder.id ? (
                <Check className="h-3.5 w-3.5 text-sky-400" />
              ) : (
                <Folder className="h-3.5 w-3.5 text-indigo-400" />
              ),
            onSelect: async () => {
              await moveFavourite(fav.id, opt.folder.id);
              setExpandedFolders((prev) => ({
                ...prev,
                [opt.folder.id]: true,
              }));
            },
          })),
          { kind: "separator", id: "sep-move-new-folder" },
          {
            kind: "action",
            id: "move-create-folder",
            label: "New folder...",
            icon: <FolderPlus className="h-3.5 w-3.5 text-sky-400" />,
            onSelect: () => startNewFolder(null, fav.id),
          },
        ],
      },
    ];
  };

  const openFavouriteMenu = (e: React.MouseEvent, fav: FavouriteItem) => {
    e.preventDefault();
    e.stopPropagation();

    const info = resolveFavouriteDisplay(fav);

    if (fav.kind === "query") {
      const sql = fav.sqlText ?? "";
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        items: [
          ...buildFavouriteManagementMenuItems(fav),
          { kind: "separator", id: "sep-qfav-actions" },
          {
            kind: "action",
            id: "qfav-open-tab",
            label: "Open in New Tab",
            icon: <FilePlus2 className="h-3.5 w-3.5 text-sky-400" />,
            onSelect: () => createTab(sql, info.primaryName).then(() => undefined),
          },
          {
            kind: "action",
            id: "qfav-insert",
            label: "Insert at Cursor",
            icon: <TerminalSquare className="h-3.5 w-3.5 text-zinc-400" />,
            onSelect: () => {
              window.dispatchEvent(
                new CustomEvent("betterquery:insert-snippet", {
                  detail: { sql, replaceWord: null },
                })
              );
            },
          },
          {
            kind: "action",
            id: "qfav-copy",
            label: "Copy Query / Template",
            icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
            onSelect: () => explorerDeps.copyText(sql, "Copied query"),
          },
          {
            kind: "action",
            id: "qfav-edit",
            label: "Edit SQL & Trigger...",
            icon: <Pencil className="h-3.5 w-3.5 text-emerald-400" />,
            onSelect: () => openEditQueryFavouriteModal(fav),
          },
          { kind: "separator", id: "sep-qfav-del" },
          {
            kind: "action",
            id: "qfav-remove",
            label: "Remove from Favourites",
            icon: <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />,
            onSelect: () => deleteFavourite(fav.id),
          },
        ],
      });
      return;
    }

    let target: ExplorerContextTarget;
    if (fav.resourceName && fav.datasetId) {
      target = {
        kind: "resource",
        projectId: fav.projectId,
        datasetId: fav.datasetId,
        resourceName: fav.resourceName,
        resourceType: info.resolvedType,
        isFav: true,
      };
    } else if (fav.datasetId) {
      target = {
        kind: "dataset",
        projectId: fav.projectId,
        datasetId: fav.datasetId,
        isFav: true,
      };
    } else {
      target = {
        kind: "project",
        projectId: fav.projectId,
        isFav: true,
      };
    }

    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        ...buildFavouriteManagementMenuItems(fav),
        { kind: "separator", id: "sep-fav-actions" },
        ...buildExplorerContextMenuItems(target, explorerDeps),
      ],
    });
  };

  const renderExpandedColumns = (
    scopeKey: string,
    target: SelectedResourceTarget,
    basePaddingLeft: number
  ) => {
    const resKey = makeResourceKey(
      target.projectId,
      target.datasetId,
      target.resourceName
    );
    const bucket = schemasByResource[resKey];

    if (!bucket || (bucket.loading && !bucket.detail)) {
      return (
        <div
          style={{ paddingLeft: basePaddingLeft }}
          className="flex items-center gap-1.5 py-1 pr-2 text-[11px] italic text-zinc-500"
        >
          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
          <span className="truncate">Loading columns...</span>
        </div>
      );
    }

    if (bucket.error && !bucket.detail) {
      return (
        <div
          style={{ paddingLeft: basePaddingLeft }}
          onClick={() => void loadResourceSchema(target, true)}
          title="Click to retry loading columns"
          className="flex cursor-pointer items-center gap-1.5 py-1 pr-2 text-[11px] text-rose-400 hover:bg-zinc-900/60"
        >
          <RefreshCw className="h-3 w-3 shrink-0" />
          <span className="truncate">{bucket.error}</span>
        </div>
      );
    }

    const cols = bucket.detail?.columns ?? [];
    const visibleCols = buildVisibleColumnRows(
      cols,
      scopeKey,
      expandedColumnPaths
    );
    if (visibleCols.length === 0) {
      return (
        <div
          style={{ paddingLeft: basePaddingLeft }}
          className="py-1 pr-2 text-[11px] italic text-zinc-500"
        >
          No columns found
        </div>
      );
    }

    return visibleCols.map((colRow) => {
      const colTooltip = [
        `${colRow.column.columnPath} · ${colRow.typeLabel}`,
        colRow.column.mode ? `(${colRow.column.mode})` : null,
        colRow.column.description ? `\n${colRow.column.description}` : null,
      ]
        .filter(Boolean)
        .join(" ");

      return (
        <div
          key={`fcol:${scopeKey}:${colRow.column.columnPath}`}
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
          style={{ paddingLeft: basePaddingLeft + colRow.depth * 12 }}
          title={colTooltip}
          onClick={() => {
            if (colRow.hasChildren) {
              toggleFavColumnPath(scopeKey, colRow.column.columnPath);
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
          onContextMenu={(e) => openColumnContextMenu(e, target, colRow)}
          className={`flex h-6 items-center justify-between gap-2 pr-2 font-mono-code text-[11px] text-zinc-300 hover:bg-zinc-900/70 ${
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
    });
  };

  const renderChildResourceNode = (
    parentScopeKey: string,
    target: SelectedResourceTarget,
    depth: number
  ) => {
    const fqn = `${target.projectId}.${target.datasetId}.${target.resourceName}`;
    const nodeKey = `${parentScopeKey}:res:${fqn}`;
    const isExpanded = Boolean(expandedNodes[nodeKey]);
    const isFav = favKeySet.has(fqn);
    const isRoutine = target.resourceType.toUpperCase() === "ROUTINE";
    const paddingLeft = depth * 12 + 8;

    return (
      <div key={nodeKey}>
        <div
          draggable
          onDragStart={(e) => {
            e.stopPropagation();
            startBetterQueryDrag(e.dataTransfer, {
              type: "explorer-object",
              insertText: `\`${fqn}\``,
              label: target.resourceName,
            });
          }}
          onDragEnd={() => clearActiveDragPayload()}
          style={{ paddingLeft }}
          onClick={() => void toggleResourceNode(nodeKey, target)}
          onContextMenu={(e) => openResourceContextMenu(e, target)}
          title={fqn}
          className="group flex h-6.5 cursor-pointer items-center justify-between gap-1 pr-2 text-xs hover:bg-zinc-900/70"
        >
          <div className="flex min-w-0 items-center gap-1">
            {isExpanded ? (
              <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />
            )}
            <ResourceTypeIcon type={target.resourceType} />
            <span className="truncate text-zinc-200">{target.resourceName}</span>
          </div>

          <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
            <button
              type="button"
              onClick={async (e) => {
                e.stopPropagation();
                await navigator.clipboard.writeText(`\`${fqn}\``);
                showToast("Copied backticked ID", "success");
              }}
              title="Copy backticked ID"
              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            >
              <Copy className="h-3 w-3" />
            </button>
            {!isRoutine && (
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
                  kind: mapResourceTypeToFavKind(target.resourceType),
                  projectId: target.projectId,
                  datasetId: target.datasetId,
                  resourceName: target.resourceName,
                });
              }}
              title={isFav ? "Remove favourite" : "Add to favourites"}
              className={`rounded p-1 hover:bg-zinc-800 ${
                isFav ? "text-amber-400" : "text-zinc-400"
              }`}
            >
              <Star className={`h-3 w-3 ${isFav ? "fill-amber-400" : ""}`} />
            </button>
          </div>
        </div>
        {isExpanded &&
          renderExpandedColumns(nodeKey, target, paddingLeft + 16)}
      </div>
    );
  };

  const renderDatasetChildren = (
    parentScopeKey: string,
    projectId: string,
    datasetId: string,
    depth: number
  ) => {
    const dsKey = `${projectId}.${datasetId}`;
    const resBucket = resourcesByDataset[dsKey];
    const paddingLeft = depth * 12 + 12;

    if (!resBucket || (resBucket.loading && resBucket.items.length === 0)) {
      return (
        <div
          style={{ paddingLeft }}
          className="flex items-center gap-1.5 py-1 pr-2 text-[11px] italic text-zinc-500"
        >
          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
          <span>Loading tables &amp; views...</span>
        </div>
      );
    }

    if (resBucket.items.length === 0) {
      return (
        <div
          style={{ paddingLeft }}
          className="py-1 pr-2 text-[11px] italic text-zinc-500"
        >
          Empty dataset
        </div>
      );
    }

    return (
      <>
        {resBucket.items.map((r) =>
          renderChildResourceNode(
            parentScopeKey,
            {
              projectId: r.projectId,
              datasetId: r.datasetId,
              resourceName: r.resourceName,
              resourceType: r.resourceType,
            },
            depth
          )
        )}
        {resBucket.hasMore && (
          <div style={{ paddingLeft }} className="py-1">
            <button
              type="button"
              onClick={() => void loadResources(projectId, datasetId, true)}
              className="text-[11px] text-sky-400 hover:underline"
            >
              Load more objects (
              {(resBucket.total - resBucket.items.length).toLocaleString()}{" "}
              remaining)...
            </button>
          </div>
        )}
      </>
    );
  };

  const renderChildDatasetNode = (
    parentScopeKey: string,
    projectId: string,
    datasetId: string,
    resourceCount: number,
    depth: number
  ) => {
    const dsKey = `${projectId}.${datasetId}`;
    const nodeKey = `${parentScopeKey}:ds:${dsKey}`;
    const isExpanded = Boolean(expandedNodes[nodeKey]);
    const isFav = favKeySet.has(`${projectId}.${datasetId}.`);
    const paddingLeft = depth * 12 + 8;

    return (
      <div key={nodeKey}>
        <div
          draggable
          onDragStart={(e) => {
            e.stopPropagation();
            startBetterQueryDrag(e.dataTransfer, {
              type: "explorer-object",
              insertText: `\`${dsKey}\``,
              label: dsKey,
            });
          }}
          onDragEnd={() => clearActiveDragPayload()}
          style={{ paddingLeft }}
          onClick={() => void toggleDatasetNode(nodeKey, projectId, datasetId)}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setContextMenu({
              x: e.clientX,
              y: e.clientY,
              items: buildExplorerContextMenuItems(
                { kind: "dataset", projectId, datasetId, isFav },
                explorerDeps
              ),
            });
          }}
          className="group flex h-6.5 cursor-pointer items-center justify-between gap-1 pr-2 text-xs hover:bg-zinc-900/70"
        >
          <div className="flex min-w-0 items-center gap-1">
            {isExpanded ? (
              <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />
            )}
            <ResourceTypeIcon type="DATASET" open={isExpanded} />
            <span className="truncate text-zinc-200">{datasetId}</span>
            {resourceCount > 0 && (
              <span className="shrink-0 text-[10px] text-zinc-500">
                ({resourceCount})
              </span>
            )}
          </div>
          <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
            <button
              type="button"
              onClick={async (e) => {
                e.stopPropagation();
                await navigator.clipboard.writeText(`\`${dsKey}\``);
                showToast("Copied backticked ID", "success");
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
                void refreshDataset(projectId, datasetId);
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
                  projectId,
                  datasetId,
                });
              }}
              title={isFav ? "Remove favourite" : "Star dataset"}
              className={`rounded p-1 hover:bg-zinc-800 ${
                isFav ? "text-amber-400" : "text-zinc-400"
              }`}
            >
              <Star className={`h-3 w-3 ${isFav ? "fill-amber-400" : ""}`} />
            </button>
          </div>
        </div>
        {isExpanded &&
          renderDatasetChildren(nodeKey, projectId, datasetId, depth + 1)}
      </div>
    );
  };

  const renderProjectChildren = (
    parentScopeKey: string,
    projectId: string,
    depth: number
  ) => {
    const dsBucket = datasetsByProject[projectId];
    const paddingLeft = depth * 12 + 12;

    if (!dsBucket || (dsBucket.loading && dsBucket.items.length === 0)) {
      return (
        <div
          style={{ paddingLeft }}
          className="flex items-center gap-1.5 py-1 pr-2 text-[11px] italic text-zinc-500"
        >
          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
          <span>Loading datasets...</span>
        </div>
      );
    }

    if (dsBucket.items.length === 0) {
      return (
        <div
          style={{ paddingLeft }}
          className="py-1 pr-2 text-[11px] italic text-zinc-500"
        >
          No cached datasets
        </div>
      );
    }

    return (
      <>
        {dsBucket.items.map((d) =>
          renderChildDatasetNode(
            parentScopeKey,
            d.projectId,
            d.datasetId,
            d.resourceCount,
            depth
          )
        )}
        {dsBucket.hasMore && (
          <div style={{ paddingLeft }} className="py-1">
            <button
              type="button"
              onClick={() => void loadDatasets(projectId, true)}
              className="text-[11px] text-sky-400 hover:underline"
            >
              Load more datasets (
              {(dsBucket.total - dsBucket.items.length).toLocaleString()}{" "}
              remaining)...
            </button>
          </div>
        )}
      </>
    );
  };

  const renderFavouriteRow = (fav: FavouriteItem, depth: number) => {
    const info = resolveFavouriteDisplay(fav);
    const nodeKey = `fav:${fav.id}`;
    const isExpanded = Boolean(expandedNodes[nodeKey]);
    const isEditing = editingFavId === fav.id;
    const isQuery = fav.kind === "query";
    const isResource = Boolean(!isQuery && fav.resourceName && fav.datasetId);
    const isDataset = Boolean(!isQuery && !isResource && fav.datasetId);
    const paddingLeft = depth * 12 + 8;

    const handleToggleExpand = () => {
      if (isEditing) return;
      if (isQuery) {
        setExpandedNodes((prev) => ({ ...prev, [nodeKey]: !prev[nodeKey] }));
        return;
      }
      if (isResource) {
        void toggleResourceNode(nodeKey, {
          projectId: fav.projectId,
          datasetId: fav.datasetId!,
          resourceName: fav.resourceName!,
          resourceType: info.resolvedType,
        });
      } else if (isDataset) {
        void toggleDatasetNode(nodeKey, fav.projectId, fav.datasetId!);
      } else {
        void toggleProjectNode(nodeKey, fav.projectId);
      }
    };

    return (
      <div key={fav.id}>
        <div
          draggable={!isEditing}
          onDragStart={(e) => {
            e.stopPropagation();
            startBetterQueryDrag(e.dataTransfer, {
              type: "favourite",
              favId: fav.id,
              insertText: info.insertText,
              label: info.primaryName,
            });
            setDraggedFavId(fav.id);
          }}
          onDragEnd={() => {
            setDraggedFavId(null);
            setDragOverTarget(null);
            clearActiveDragPayload();
          }}
          style={{ paddingLeft }}
          onClick={handleToggleExpand}
          onDoubleClick={() => {
            if (isQuery && !isEditing && fav.sqlText) {
              void createTab(fav.sqlText, info.primaryName);
            }
          }}
          onContextMenu={(e) => openFavouriteMenu(e, fav)}
          title={
            isQuery
              ? `${info.primaryName}\nDrag into SQL editor to insert query, or double-click to open in new tab`
              : info.hasCustomLabel
                ? `${info.primaryName} (${info.fqn})`
                : `${info.fqn} (${info.resolvedType})`
          }
          className="group flex cursor-pointer items-center justify-between gap-1 py-1 pr-2 text-xs hover:bg-zinc-900/70"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            {isExpanded ? (
              <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />
            )}
            <ResourceTypeIcon type={info.resolvedType} open={isExpanded} />
            <div className="min-w-0 flex-1">
              {isEditing ? (
                <input
                  ref={editFavInputRef}
                  type="text"
                  value={editingFavLabel}
                  onChange={(e) => setEditingFavLabel(e.target.value)}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void submitRenameFav(
                        fav.id,
                        isQuery ? info.primaryName : ""
                      );
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      cancelEditRef.current = true;
                      setEditingFavId(null);
                    }
                  }}
                  onBlur={() =>
                    void submitRenameFav(
                      fav.id,
                      isQuery ? info.primaryName : ""
                    )
                  }
                  placeholder={info.defaultName}
                  className="w-full rounded border border-sky-500 bg-zinc-900 px-1.5 py-0.5 text-xs text-zinc-100 outline-none"
                />
              ) : (
                <>
                  <div className="flex items-center gap-1.5">
                    <span className="truncate font-medium text-zinc-200">
                      {info.primaryName}
                    </span>
                    {isQuery && fav.trigger && (
                      <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.2 font-mono-code text-[10px] font-normal text-emerald-300">
                        {fav.trigger}
                      </span>
                    )}
                  </div>
                  <div className="truncate font-mono-code text-[10px] text-zinc-500">
                    {info.subtitle}
                  </div>
                </>
              )}
            </div>
          </div>

          {!isEditing && (
            <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
              {isQuery && fav.sqlText && (
                <>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void createTab(fav.sqlText!, info.primaryName);
                    }}
                    title="Open query in new tab"
                    className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-sky-300"
                  >
                    <FilePlus2 className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      window.dispatchEvent(
                        new CustomEvent("betterquery:insert-snippet", {
                          detail: { sql: fav.sqlText!, replaceWord: null },
                        })
                      );
                    }}
                    title="Insert query / template at cursor"
                    className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                  >
                    <TerminalSquare className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      openEditQueryFavouriteModal(fav);
                    }}
                    title="Edit query & trigger"
                    className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-emerald-300"
                  >
                    <Code2 className="h-3 w-3" />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  cancelEditRef.current = false;
                  setEditingFavId(fav.id);
                  setEditingFavLabel(fav.label?.trim() || info.defaultName);
                }}
                title="Rename favourite"
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <Pencil className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={async (e) => {
                  e.stopPropagation();
                  await navigator.clipboard.writeText(info.backtickedId);
                  showToast(
                    isQuery ? "Copied query" : "Copied backticked ID",
                    "success"
                  );
                }}
                title={isQuery ? "Copy SQL query" : "Copy backticked ID"}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <Copy className="h-3 w-3" />
              </button>
              {isResource && info.resolvedType !== "ROUTINE" && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void previewResource({
                      projectId: fav.projectId,
                      datasetId: fav.datasetId!,
                      resourceName: fav.resourceName!,
                      resourceType: info.resolvedType,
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
                  if (isQuery) {
                    void deleteFavourite(fav.id);
                  } else {
                    void toggleFavourite({
                      kind: fav.kind as
                        | "project"
                        | "dataset"
                        | "table"
                        | "view"
                        | "routine",
                      projectId: fav.projectId,
                      datasetId: fav.datasetId,
                      resourceName: fav.resourceName,
                    });
                  }
                }}
                title="Remove favourite"
                className="rounded p-1 text-amber-400 hover:bg-zinc-800"
              >
                <Star className="h-3 w-3 fill-amber-400" />
              </button>
            </div>
          )}
        </div>

        {isExpanded &&
          (isQuery ? (
            <div
              style={{ paddingLeft: paddingLeft + 18 }}
              className="pr-2 pb-1.5"
            >
              <div className="rounded border border-zinc-800/80 bg-zinc-900/60 p-2">
                <pre className="max-h-36 overflow-auto font-mono-code text-[11px] leading-relaxed whitespace-pre-wrap break-words text-zinc-300">
                  {fav.sqlText}
                </pre>
                <div className="mt-1.5 flex items-center gap-1.5 border-t border-zinc-800/80 pt-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (fav.sqlText) {
                        void createTab(fav.sqlText, info.primaryName);
                      }
                    }}
                    className="flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-[10px] text-sky-300 hover:bg-zinc-800"
                  >
                    <FilePlus2 className="h-2.5 w-2.5" />
                    <span>Open Tab</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (fav.sqlText) explorerDeps.insertSql(fav.sqlText);
                    }}
                    className="flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-300 hover:bg-zinc-800"
                  >
                    <TerminalSquare className="h-2.5 w-2.5" />
                    <span>Insert</span>
                  </button>
                </div>
              </div>
            </div>
          ) : isResource ? (
            renderExpandedColumns(
              nodeKey,
              {
                projectId: fav.projectId,
                datasetId: fav.datasetId!,
                resourceName: fav.resourceName!,
                resourceType: info.resolvedType,
              },
              paddingLeft + 16
            )
          ) : isDataset ? (
            renderDatasetChildren(
              nodeKey,
              fav.projectId,
              fav.datasetId!,
              depth + 1
            )
          ) : (
            renderProjectChildren(nodeKey, fav.projectId, depth + 1)
          ))}
      </div>
    );
  };

  const renderInlineNewFolderInput = (paddingLeft: number) => (
    <div style={{ paddingLeft }} className="py-1 pr-2">
      <div className="flex items-center gap-1.5 rounded border border-sky-500/70 bg-zinc-900 px-2 py-1">
        <FolderPlus className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
        <input
          ref={newFolderInputRef}
          type="text"
          value={newFolderName}
          onChange={(e) => setNewFolderName(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              e.preventDefault();
              void submitNewFolder();
            } else if (e.key === "Escape") {
              e.preventDefault();
              cancelEditRef.current = true;
              setCreatingParentId(undefined);
              setNewFolderName("");
              setPendingMoveFavId(null);
            }
          }}
          onBlur={() => void submitNewFolder()}
          placeholder="Sub-folder name..."
          className="min-w-0 flex-1 bg-transparent text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none"
        />
      </div>
    </div>
  );

  const renderFolderNode = (node: FavouriteFolderNode, depth: number) => {
    const { folder, children, items, totalItemCount } = node;
    const isFolderCollapsed = isFiltered
      ? false
      : !expandedFolders[folder.id];
    const isFolderEditing = editingFolderId === folder.id;
    const isDropTarget = dragOverTarget === folder.id;
    const paddingLeft = depth * 12 + 8;
    const creatingInsideThis = creatingParentId === folder.id;

    const onFolderDragEnterOrOver = (e: React.DragEvent) => {
      if (!canDropIntoFolder(e, folder.id)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "move";
      if (dragOverTarget !== folder.id) {
        setDragOverTarget(folder.id);
      }
    };

    return (
      <div
        key={folder.id}
        onDragEnter={onFolderDragEnterOrOver}
        onDragOver={onFolderDragEnterOrOver}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node)) {
            return;
          }
          if (dragOverTarget === folder.id) {
            setDragOverTarget(null);
          }
        }}
        onDrop={(e) => void handleDropOnFolder(e, folder.id)}
        className={
          isDropTarget
            ? "rounded bg-indigo-500/15 ring-1 ring-inset ring-indigo-500/50"
            : ""
        }
      >
        <div
          draggable={!isFolderEditing}
          onDragStart={(e) => {
            e.stopPropagation();
            startBetterQueryDrag(e.dataTransfer, {
              type: "favourite-folder",
              folderId: folder.id,
              label: folder.name,
            });
            setDraggedFolderId(folder.id);
          }}
          onDragEnd={() => {
            setDraggedFolderId(null);
            setDragOverTarget(null);
            clearActiveDragPayload();
          }}
          style={{ paddingLeft }}
          onClick={() => {
            if (!isFolderEditing) {
              setExpandedFolders((prev) => ({
                ...prev,
                [folder.id]: !prev[folder.id],
              }));
            }
          }}
          onContextMenu={(e) => openFolderContextMenu(e, folder)}
          className="group flex h-7 cursor-pointer items-center justify-between gap-1 pr-2 text-xs hover:bg-zinc-900/70"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            {isFolderCollapsed ? (
              <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />
            ) : (
              <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" />
            )}
            {isFolderCollapsed ? (
              <Folder className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
            ) : (
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
            )}
            {isFolderEditing ? (
              <input
                ref={editFolderInputRef}
                type="text"
                value={editingFolderName}
                onChange={(e) => setEditingFolderName(e.target.value)}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void submitRenameFolder(folder.id);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    cancelEditRef.current = true;
                    setEditingFolderId(null);
                  }
                }}
                onBlur={() => void submitRenameFolder(folder.id)}
                className="min-w-0 flex-1 rounded border border-sky-500 bg-zinc-900 px-1.5 py-0.5 text-xs text-zinc-100 outline-none"
              />
            ) : (
              <>
                <span className="truncate font-medium text-zinc-200">
                  {folder.name}
                </span>
                <span className="shrink-0 text-[10px] text-zinc-500">
                  ({totalItemCount})
                </span>
              </>
            )}
          </div>

          {!isFolderEditing && (
            <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  startNewFolder(folder.id);
                }}
                title="New sub-folder"
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <FolderPlus className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  cancelEditRef.current = false;
                  setEditingFolderId(folder.id);
                  setEditingFolderName(folder.name);
                }}
                title="Rename folder"
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <Pencil className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={async (e) => {
                  e.stopPropagation();
                  await deleteFavouriteFolder(folder.id);
                  showToast(`Deleted folder "${folder.name}"`, "info");
                }}
                title="Delete folder (keep items)"
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-rose-400"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>

        {!isFolderCollapsed && (
          <div>
            {creatingInsideThis && renderInlineNewFolderInput(paddingLeft + 12)}
            {children.map((childNode) => renderFolderNode(childNode, depth + 1))}
            {items.length === 0 && children.length === 0 && !creatingInsideThis ? (
              <div
                style={{ paddingLeft: paddingLeft + 20 }}
                className="py-1 text-[10px] italic text-zinc-600"
              >
                Drag items or sub-folders here
              </div>
            ) : (
              items.map((fav) => renderFavouriteRow(fav, depth + 1))
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside className="flex h-full flex-col bg-zinc-950">
      {/* Header */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-zinc-800 px-3">
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
          <Star className="h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-400" />
          <span>Favourites</span>
          <span className="rounded bg-zinc-900 px-1.5 py-0.2 text-[10px] font-normal text-zinc-500">
            {isFiltered ? `${matchCount}/${favourites.length}` : favourites.length}
          </span>
        </div>

        <div className="flex items-center gap-1">
          {favouriteFolders.length > 0 && !isFiltered && (
            <button
              type="button"
              onClick={toggleAllFolders}
              title={
                allFoldersCollapsed
                  ? "Expand all folders"
                  : "Collapse all folders"
              }
              className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
            >
              {allFoldersCollapsed ? (
                <ChevronsUpDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronsDownUp className="h-3.5 w-3.5" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => openNewQueryFavouriteModal()}
            title="New SQL template / saved query"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-emerald-300"
          >
            <FilePlus2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => startNewFolder(null)}
            title="New favourite folder"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
          >
            <FolderPlus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              void (async () => {
                try {
                  const dest = await save({
                    title: "Export Favourites & SQL Templates",
                    defaultPath: "betterquery-favourites.json",
                    filters: [{ name: "JSON", extensions: ["json"] }],
                  });
                  if (typeof dest !== "string" || !dest) return;
                  const count = await tauriApi.favouritesExportJson(dest);
                  showToast(
                    `Exported ${count} favourite${count === 1 ? "" : "s"} to JSON`,
                    "success"
                  );
                } catch (err) {
                  showToast(normalizeIpcError(err).message, "error");
                }
              })();
            }}
            title="Export favourites & SQL templates to JSON"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
          >
            <Download className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              void (async () => {
                try {
                  const src = await open({
                    multiple: false,
                    title: "Import Favourites & SQL Templates",
                    filters: [{ name: "JSON", extensions: ["json"] }],
                  });
                  if (typeof src !== "string" || !src) return;
                  const summary = await tauriApi.favouritesImportJson(src);
                  await loadFavourites();
                  const skippedNote =
                    summary.favouritesSkipped > 0
                      ? ` (${summary.favouritesSkipped} skipped)`
                      : "";
                  showToast(
                    `Imported ${summary.favouritesImported} favourite${summary.favouritesImported === 1 ? "" : "s"} and ${summary.foldersImported} folder${summary.foldersImported === 1 ? "" : "s"}${skippedNote}`,
                    "success"
                  );
                } catch (err) {
                  showToast(normalizeIpcError(err).message, "error");
                }
              })();
            }}
            title="Import favourites & SQL templates from JSON"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
          >
            <Upload className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Favourites Search Input */}
      <div className="shrink-0 border-b border-zinc-800 p-2">
        <div className="relative">
          <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-zinc-500" />
          <input
            type="text"
            value={favouritesFilter}
            onChange={(e) => setFavouritesFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && favouritesFilter) {
                e.stopPropagation();
                setFavouritesFilter("");
              }
            }}
            placeholder="Search favourites, folders & SQL..."
            className="w-full rounded-md border border-zinc-800 bg-zinc-900 py-1.5 pr-7 pl-8 text-xs text-zinc-200 placeholder:text-zinc-600 focus:border-amber-500/70 focus:outline-none"
          />
          {favouritesFilter && (
            <button
              type="button"
              onClick={() => setFavouritesFilter("")}
              title="Clear favourites search"
              className="absolute top-1.5 right-1.5 rounded p-0.5 text-zinc-500 hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {/* Inline root folder creator */}
        {creatingParentId === null && renderInlineNewFolderInput(10)}

        {favourites.length === 0 &&
        favouriteFolders.length === 0 &&
        creatingParentId === undefined ? (
          <div className="px-3 py-4 text-xs text-zinc-500">
            Star any project, dataset, table, or saved query to pin it here for quick access.
          </div>
        ) : isFiltered &&
          matchCount === 0 &&
          filteredRootFolders.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-3 py-6 text-center text-xs text-zinc-500">
            <span>
              No favourites match &quot;{favouritesFilter.trim()}&quot;.
            </span>
            <button
              type="button"
              onClick={() => setFavouritesFilter("")}
              className="rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
            >
              Clear Search
            </button>
          </div>
        ) : (
          <>
            {/* Recursive Folders */}
            {filteredRootFolders.map((node) => renderFolderNode(node, 0))}

            {/* Root / Unfiled Favourites (+ drop zone to unfile items or folders) */}
            <div
              onDragEnter={(e) => {
                if (!canDropIntoFolder(e, null)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (dragOverTarget !== "__root__") {
                  setDragOverTarget("__root__");
                }
              }}
              onDragOver={(e) => {
                if (!canDropIntoFolder(e, null)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (dragOverTarget !== "__root__") {
                  setDragOverTarget("__root__");
                }
              }}
              onDragLeave={(e) => {
                if (e.currentTarget.contains(e.relatedTarget as Node)) {
                  return;
                }
                if (dragOverTarget === "__root__") {
                  setDragOverTarget(null);
                }
              }}
              onDrop={(e) => void handleDropOnFolder(e, null)}
              className={
                dragOverTarget === "__root__"
                  ? "min-h-6 rounded bg-sky-500/10 ring-1 ring-inset ring-sky-500/30"
                  : favouriteFolders.length > 0 &&
                      (draggedFavId || draggedFolderId)
                    ? "min-h-5"
                    : ""
              }
            >
              {filteredUnfiled.map((fav) => renderFavouriteRow(fav, 0))}
            </div>
          </>
        )}
      </div>
      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </aside>
  );
}
