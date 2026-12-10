import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Copy,
  ExternalLink,
  FileCode2,
  FileJson,
  FilePlus,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  FolderX,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import {
  clearActiveDragPayload,
  getActiveDragPayload,
  readBetterQueryDrag,
  startBetterQueryDrag,
} from "../../lib/drag-payload";
import {
  fileBasename,
  isPathInsideDir,
  normalizeWindowsPath,
  parentDirPath,
  pathsEqual,
  relativePathFrom,
} from "../../lib/path-utils";
import { normalizeIpcError } from "../../lib/tauri-api";
import { useFilesStore } from "../../store/useFilesStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useToastStore } from "../../store/useToastStore";
import { isTabDirty, useWorkspaceStore } from "../../store/useWorkspaceStore";
import type { FsEntry } from "../../types/ipc";
import {
  ContextMenu,
  type ContextMenuItem,
  type ContextMenuState,
} from "../ui/ContextMenu";

type InlineDraft =
  | {
      kind: "new_sql" | "new_file" | "new_folder";
      parentDir: string;
      depth: number;
    }
  | {
      kind: "rename";
      entry: FsEntry;
      depth: number;
    };

export function FileExplorer() {
  const {
    rootPath,
    expandedDirs,
    entriesByDir,
    loadingDirs,
    selectedPath,
    selectedIsDir,
    filterQuery,
    searchResults,
    error,
    openFolder,
    pickAndOpenFolder,
    pickAndOpenFile,
    closeFolder,
    toggleDir,
    refreshAllOpenDirs,
    collapseAll,
    setSelected,
    setFilterQuery,
    createNewFile,
    createNewFolder,
    renameEntry,
    moveEntry,
    deleteEntry,
    revealInExplorer,
  } = useFilesStore();

  const { settings } = useSettingsStore();
  const { tabs, activeTabId, openFileInTab } = useWorkspaceStore();
  const { showToast } = useToastStore();

  const [inlineDraft, setInlineDraft] = useState<InlineDraft | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftError, setDraftError] = useState<string | null>(null);
  const committingDraftRef = useRef(false);
  const cancelledDraftRef = useRef(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [pendingDelete, setPendingDelete] = useState<FsEntry | null>(null);
  const [draggedEntry, setDraggedEntry] = useState<{
    path: string;
    name: string;
    isDir: boolean;
  } | null>(null);
  const [dragOverDir, setDragOverDir] = useState<string | null>(null);
  const [pathBarOpen, setPathBarOpen] = useState(false);
  const [directPathInput, setDirectPathInput] = useState("");

  const handleOpenDirectPath = async () => {
    let cleaned = directPathInput.trim();
    if (
      cleaned.length >= 2 &&
      ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
        (cleaned.startsWith("'") && cleaned.endsWith("'")))
    ) {
      cleaned = cleaned.slice(1, -1).trim();
    }
    if (!cleaned) return;
    await openFolder(cleaned, true);
    if (!useFilesStore.getState().error) {
      setDirectPathInput("");
      setPathBarOpen(false);
    }
  };

  const activeTab = tabs.find((t) => t.id === activeTabId);

  const dirtyPaths = useMemo(() => {
    const set = new Set<string>();
    for (const t of tabs) {
      if (t.filePath && isTabDirty(t)) {
        set.add(normalizeWindowsPath(t.filePath).toLowerCase());
      }
    }
    return set;
  }, [tabs]);

  const targetCreateDir = useMemo(() => {
    if (!rootPath) return null;
    if (!selectedPath) return rootPath;
    return selectedIsDir ? selectedPath : parentDirPath(selectedPath);
  }, [rootPath, selectedPath, selectedIsDir]);

  const startCreate = (
    kind: "new_sql" | "new_file" | "new_folder",
    parentDir: string,
    depth = 0
  ) => {
    committingDraftRef.current = false;
    cancelledDraftRef.current = false;
    const normParent = normalizeWindowsPath(parentDir);
    if (!expandedDirs[normParent]) {
      void toggleDir(normParent);
    }
    setContextMenu(null);
    setDraftError(null);
    setDraftName(
      kind === "new_sql"
        ? "new_query.sql"
        : kind === "new_file"
          ? "notes.txt"
          : "new_folder"
    );
    setInlineDraft({ kind, parentDir: normParent, depth });
  };

  const startRename = (entry: FsEntry, depth = 0) => {
    committingDraftRef.current = false;
    cancelledDraftRef.current = false;
    setContextMenu(null);
    setDraftError(null);
    setDraftName(entry.name);
    setInlineDraft({ kind: "rename", entry, depth });
  };

  const commitInlineDraft = async () => {
    if (!inlineDraft || committingDraftRef.current || cancelledDraftRef.current) {
      return;
    }
    const draft = inlineDraft;
    const trimmed = draftName.trim();
    if (!trimmed) {
      cancelledDraftRef.current = true;
      setInlineDraft(null);
      return;
    }

    committingDraftRef.current = true;
    try {
      if (draft.kind === "new_sql") {
        await createNewFile(draft.parentDir, trimmed, true);
      } else if (draft.kind === "new_file") {
        await createNewFile(draft.parentDir, trimmed, false);
      } else if (draft.kind === "new_folder") {
        await createNewFolder(draft.parentDir, trimmed);
      } else if (draft.kind === "rename") {
        if (trimmed !== draft.entry.name) {
          await renameEntry(draft.entry, trimmed);
        }
      }
      setInlineDraft(null);
      setDraftError(null);
    } catch (err) {
      setDraftError(normalizeIpcError(err).message);
    } finally {
      committingDraftRef.current = false;
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    const target = pendingDelete;
    setPendingDelete(null);
    try {
      await deleteEntry(target);
    } catch (err) {
      setDraftError(normalizeIpcError(err).message);
    }
  };

  const getActiveDraggedEntry = () => {
    const payload = getActiveDragPayload();
    if (payload?.type === "workspace-entry") return payload;
    return draggedEntry;
  };

  const canDropIntoDir = (
    dragged: { path: string; isDir: boolean } | null,
    targetDir: string
  ): boolean => {
    if (!dragged) return false;
    if (pathsEqual(parentDirPath(dragged.path), targetDir)) return false;
    if (dragged.isDir && isPathInsideDir(targetDir, dragged.path)) return false;
    return true;
  };

  const handleDropIntoDir = async (
    e: React.DragEvent,
    targetDir: string
  ) => {
    const payload = readBetterQueryDrag(e.dataTransfer);
    const source =
      payload?.type === "workspace-entry" ? payload : draggedEntry;
    setDraggedEntry(null);
    setDragOverDir(null);
    clearActiveDragPayload();
    if (!source || !canDropIntoDir(source, targetDir)) return;

    e.preventDefault();
    e.stopPropagation();

    try {
      await moveEntry(source.path, source.isDir, targetDir);
      showToast(
        `Moved "${source.name}" to ${fileBasename(targetDir)}`,
        "success"
      );
    } catch (err) {
      const msg = normalizeIpcError(err).message;
      setDraftError(msg);
      showToast(msg, "error", 4000);
    }
  };

  // Empty state when no workspace folder is open
  if (!rootPath) {
    const recent = settings.recentFolders ?? [];
    return (
      <div className="flex h-full flex-col bg-zinc-950 p-3 text-xs">
        <div className="mb-3 text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
          Local Workspace
        </div>
        <p className="mb-3 leading-relaxed text-zinc-400">
          Open a folder to browse, create, edit, and save <code className="font-mono-code text-zinc-200">.sql</code> scripts directly on disk.
        </p>

        <div className="space-y-2">
          <button
            type="button"
            onClick={() => void pickAndOpenFolder()}
            className="flex w-full items-center justify-center gap-2 rounded-md bg-sky-600 px-3 py-2 text-xs font-medium text-white transition hover:bg-sky-500"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            <span>Open Folder...</span>
          </button>
          <button
            type="button"
            onClick={() => void pickAndOpenFile()}
            className="flex w-full items-center justify-center gap-2 rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-200 transition hover:border-zinc-700 hover:bg-zinc-800"
          >
            <FileCode2 className="h-3.5 w-3.5 text-sky-400" />
            <span>Open SQL File...</span>
          </button>
        </div>

        {error && (
          <div className="mt-3 rounded-md border border-rose-500/35 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-300">
            {error}
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleOpenDirectPath();
          }}
          className="mt-4 space-y-1.5 border-t border-zinc-800/80 pt-3"
        >
          <label className="block text-[11px] font-medium text-zinc-400">
            Or open path directly (local or UNC)
          </label>
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={directPathInput}
              onChange={(e) => setDirectPathInput(e.target.value)}
              placeholder="\\server\share\folder or Z:\sql"
              className="min-w-0 flex-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 font-mono-code text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!directPathInput.trim()}
              className="shrink-0 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-40"
            >
              Open
            </button>
          </div>
        </form>

        {recent.length > 0 && (
          <div className="mt-5">
            <div className="mb-1.5 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase">
              Recent Folders
            </div>
            <div className="space-y-1">
              {recent.map((folder) => (
                <button
                  key={folder}
                  type="button"
                  onClick={() => void openFolder(folder, true)}
                  title={folder}
                  className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-zinc-900"
                >
                  <Folder className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <div className="min-w-0">
                    <div className="truncate font-medium text-zinc-200">
                      {fileBasename(folder)}
                    </div>
                    <div className="truncate text-[10px] text-zinc-500">
                      {folder}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  const renderInlineInput = (depth: number) => {
    if (!inlineDraft || inlineDraft.kind === "rename") return null;
    return (
      <div
        style={{ paddingLeft: depth * 14 + 8 }}
        className="flex items-center gap-1.5 bg-zinc-900/70 py-1 pr-2"
      >
        <span className="h-3 w-3 shrink-0" aria-hidden="true" />
        {inlineDraft.kind === "new_folder" ? (
          <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400" />
        ) : (
          <FileCode2 className="h-3.5 w-3.5 shrink-0 text-sky-400" />
        )}
        <input
          type="text"
          autoFocus
          value={draftName}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setDraftName(e.target.value)}
          onBlur={() => void commitInlineDraft()}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void commitInlineDraft();
            } else if (e.key === "Escape") {
              e.preventDefault();
              cancelledDraftRef.current = true;
              setInlineDraft(null);
              setDraftError(null);
            }
          }}
          className="min-w-0 flex-1 rounded bg-zinc-950 px-1.5 py-0.5 text-xs text-zinc-100 outline-none ring-1 ring-sky-500"
        />
      </div>
    );
  };

  const renderDirChildren = (dirPath: string, depth: number) => {
    const entries = entriesByDir[dirPath] ?? [];
    const isLoading = Boolean(loadingDirs[dirPath]);
    const showCreateHere =
      inlineDraft &&
      inlineDraft.kind !== "rename" &&
      pathsEqual(inlineDraft.parentDir, dirPath);

    return (
      <>
        {showCreateHere && renderInlineInput(depth)}
        {isLoading && entries.length === 0 && (
          <div
            style={{ paddingLeft: depth * 14 + 14 }}
            className="py-1 text-[11px] italic text-zinc-500"
          >
            Loading...
          </div>
        )}
        {entries.map((entry) => {
          const norm = normalizeWindowsPath(entry.path);
          const isOpen = entry.isDir && Boolean(expandedDirs[norm]);
          const isRenaming =
            inlineDraft?.kind === "rename" &&
            pathsEqual(inlineDraft.entry.path, entry.path);
          const isSelected = pathsEqual(selectedPath, entry.path);
          const isActiveFile =
            !entry.isDir && pathsEqual(activeTab?.filePath, entry.path);
          const isDirty =
            !entry.isDir && dirtyPaths.has(norm.toLowerCase());
          const isDropTarget =
            entry.isDir && dragOverDir !== null && pathsEqual(dragOverDir, norm);

          const onFolderDragEnterOrOver = (e: React.DragEvent) => {
            if (!entry.isDir) return;
            const current = getActiveDraggedEntry();
            if (!canDropIntoDir(current, norm)) return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = "move";
            if (!pathsEqual(dragOverDir, norm)) {
              setDragOverDir(norm);
            }
          };

          return (
            <div key={entry.path}>
              <div
                draggable={!isRenaming}
                onDragStart={(e) => {
                  e.stopPropagation();
                  startBetterQueryDrag(e.dataTransfer, {
                    type: "workspace-entry",
                    path: entry.path,
                    name: entry.name,
                    isDir: entry.isDir,
                  });
                  setDraggedEntry({
                    path: entry.path,
                    name: entry.name,
                    isDir: entry.isDir,
                  });
                }}
                onDragEnd={() => {
                  setDraggedEntry(null);
                  setDragOverDir(null);
                  clearActiveDragPayload();
                }}
                onDragEnter={onFolderDragEnterOrOver}
                onDragOver={onFolderDragEnterOrOver}
                onDragLeave={(e) => {
                  if (!entry.isDir) return;
                  if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                  if (pathsEqual(dragOverDir, norm)) {
                    setDragOverDir(null);
                  }
                }}
                onDrop={(e) => {
                  if (!entry.isDir) return;
                  void handleDropIntoDir(e, norm);
                }}
                style={{ paddingLeft: depth * 14 + 8 }}
                onClick={() => {
                  setSelected(entry.path, entry.isDir);
                  if (entry.isDir) {
                    void toggleDir(entry.path);
                  } else {
                    void openFileInTab(entry.path);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setSelected(entry.path, entry.isDir);
                  openEntryContextMenu(e, entry, depth);
                }}
                onKeyDown={(e) => {
                  if (e.key === "F2") {
                    e.preventDefault();
                    startRename(entry, depth);
                  }
                }}
                tabIndex={0}
                className={`group flex cursor-pointer items-center justify-between gap-1 py-1 pr-2 text-xs outline-none ${
                  isDropTarget
                    ? "rounded bg-sky-500/20 text-sky-100 ring-1 ring-inset ring-sky-400"
                    : isActiveFile
                      ? "bg-sky-500/15 text-sky-100"
                      : isSelected
                        ? "bg-zinc-900 text-zinc-100"
                        : "text-zinc-300 hover:bg-zinc-900/70"
                }`}
              >
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  {entry.isDir ? (
                    <>
                      {isOpen ? (
                        <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" />
                      ) : (
                        <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />
                      )}
                      {isOpen ? (
                        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                      ) : (
                        <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                      )}
                    </>
                  ) : (
                    <>
                      <span className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <FileIcon entry={entry} />
                    </>
                  )}

                  {isRenaming ? (
                    <input
                      type="text"
                      autoFocus
                      value={draftName}
                      onClick={(e) => e.stopPropagation()}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => setDraftName(e.target.value)}
                      onBlur={() => void commitInlineDraft()}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void commitInlineDraft();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          cancelledDraftRef.current = true;
                          setInlineDraft(null);
                          setDraftError(null);
                        }
                      }}
                      className="min-w-0 flex-1 rounded bg-zinc-950 px-1.5 py-0.5 text-xs text-zinc-100 outline-none ring-1 ring-sky-500"
                    />
                  ) : (
                    <>
                      <span className="truncate">{entry.name}</span>
                      {isDirty && (
                        <span
                          title="Unsaved changes"
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400"
                        />
                      )}
                    </>
                  )}
                </div>

                {!isRenaming && (
                  <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                    {entry.isDir && (
                      <>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            startCreate("new_sql", entry.path, depth + 1);
                          }}
                          title="New SQL Script"
                          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                        >
                          <FileCode2 className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            startCreate("new_folder", entry.path, depth + 1);
                          }}
                          title="New Folder"
                          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                        >
                          <FolderPlus className="h-3 w-3" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        startRename(entry, depth);
                      }}
                      title="Rename (F2)"
                      className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPendingDelete(entry);
                      }}
                      title="Delete"
                      className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-rose-400"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                )}
              </div>

              {entry.isDir && isOpen && renderDirChildren(norm, depth + 1)}
            </div>
          );
        })}
      </>
    );
  };

  const openEntryContextMenu = (
    e: React.MouseEvent,
    entry: FsEntry,
    depth = 0
  ) => {
    const items: ContextMenuItem[] = [
      { kind: "header", id: "hdr-fs", label: entry.name },
    ];

    if (entry.isDir) {
      items.push(
        {
          kind: "action",
          id: "fs-new-sql",
          label: "New SQL Script",
          icon: <FileCode2 className="h-3.5 w-3.5 text-sky-400" />,
          onSelect: () => startCreate("new_sql", entry.path, depth + 1),
        },
        {
          kind: "action",
          id: "fs-new-file",
          label: "New File",
          icon: <FilePlus className="h-3.5 w-3.5 text-zinc-400" />,
          onSelect: () => startCreate("new_file", entry.path, depth + 1),
        },
        {
          kind: "action",
          id: "fs-new-folder",
          label: "New Folder",
          icon: <FolderPlus className="h-3.5 w-3.5 text-amber-400" />,
          onSelect: () => startCreate("new_folder", entry.path, depth + 1),
        },
        { kind: "separator", id: "sep-fs-create" }
      );
    } else {
      items.push(
        {
          kind: "action",
          id: "fs-open",
          label: "Open in Editor",
          icon: <FileIcon entry={entry} />,
          onSelect: () => openFileInTab(entry.path),
        },
        { kind: "separator", id: "sep-fs-open" }
      );
    }

    items.push(
      {
        kind: "action",
        id: "fs-rename",
        label: "Rename",
        icon: <Pencil className="h-3.5 w-3.5 text-zinc-400" />,
        shortcut: "F2",
        onSelect: () => startRename(entry, depth),
      },
      {
        kind: "action",
        id: "fs-copy-full",
        label: "Copy Full Path",
        icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
        onSelect: async () => {
          await navigator.clipboard.writeText(entry.path);
          showToast("Copied full path", "success");
        },
      },
      {
        kind: "action",
        id: "fs-copy-rel",
        label: "Copy Relative Path",
        icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
        onSelect: async () => {
          await navigator.clipboard.writeText(
            relativePathFrom(entry.path, rootPath)
          );
          showToast("Copied relative path", "success");
        },
      },
      {
        kind: "action",
        id: "fs-reveal",
        label: "Reveal in File Explorer",
        icon: <ExternalLink className="h-3.5 w-3.5 text-zinc-400" />,
        onSelect: () => revealInExplorer(entry.path),
      },
      { kind: "separator", id: "sep-fs-del" },
      {
        kind: "action",
        id: "fs-delete",
        label: "Delete",
        danger: true,
        icon: <Trash2 className="h-3.5 w-3.5" />,
        onSelect: () => setPendingDelete(entry),
      }
    );

    setContextMenu({ x: e.clientX, y: e.clientY, items });
  };

  return (
    <div className="relative flex h-full flex-col bg-zinc-950">
      {/* Folder Toolbar */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-1 border-b border-zinc-800 px-2.5">
        <span
          title={rootPath}
          className="truncate text-[11px] font-semibold tracking-wide text-zinc-200 uppercase"
        >
          {fileBasename(rootPath)}
        </span>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() =>
              targetCreateDir && startCreate("new_sql", targetCreateDir, 0)
            }
            title="New SQL Script"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-sky-400"
          >
            <FileCode2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() =>
              targetCreateDir && startCreate("new_file", targetCreateDir, 0)
            }
            title="New File"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
          >
            <FilePlus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() =>
              targetCreateDir && startCreate("new_folder", targetCreateDir, 0)
            }
            title="New Folder"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
          >
            <FolderPlus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void refreshAllOpenDirs()}
            title="Refresh Files"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={collapseAll}
            title="Collapse Folders"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
          >
            <ChevronsDownUp className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void pickAndOpenFolder()}
            title="Open Different Folder (Ctrl+Shift+O)"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
          >
            <FolderOpen className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setPathBarOpen((v) => !v)}
            title="Open folder by path (local or network UNC)"
            className={`rounded p-1 transition ${
              pathBarOpen
                ? "bg-zinc-900 text-sky-400"
                : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
            }`}
          >
            <FolderInput className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void closeFolder()}
            title="Close Folder"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-rose-400"
          >
            <FolderX className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {pathBarOpen && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleOpenDirectPath();
          }}
          className="flex items-center gap-1.5 border-b border-zinc-800 bg-zinc-900/50 p-2"
        >
          <input
            type="text"
            autoFocus
            value={directPathInput}
            onChange={(e) => setDirectPathInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setPathBarOpen(false);
              }
            }}
            placeholder="\\server\share\folder or Z:\sql"
            className="min-w-0 flex-1 rounded border border-zinc-700 bg-zinc-950 px-2 py-1 font-mono-code text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!directPathInput.trim()}
            className="shrink-0 rounded bg-sky-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-sky-500 disabled:opacity-40"
          >
            Open
          </button>
        </form>
      )}

      {/* Filter Input */}
      <div className="border-b border-zinc-800 p-2">
        <div className="relative">
          <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-zinc-500" />
          <input
            type="text"
            value={filterQuery}
            onChange={(e) => void setFilterQuery(e.target.value)}
            placeholder="Filter files in folder..."
            className="w-full rounded-md border border-zinc-800 bg-zinc-900 py-1.5 pr-7 pl-8 text-xs text-zinc-200 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
          />
          {filterQuery && (
            <button
              type="button"
              onClick={() => void setFilterQuery("")}
              className="absolute top-1.5 right-1.5 rounded p-0.5 text-zinc-500 hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {(error || draftError) && (
        <div className="flex items-center justify-between gap-2 border-b border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
          <span className="truncate">{draftError ?? error}</span>
          <button
            type="button"
            onClick={() => setDraftError(null)}
            className="shrink-0 text-rose-300 hover:text-white"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* File Tree or Filtered Results */}
      <div
        onDragEnter={(e) => {
          const current = getActiveDraggedEntry();
          if (!canDropIntoDir(current, rootPath)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          if (!pathsEqual(dragOverDir, rootPath)) {
            setDragOverDir(rootPath);
          }
        }}
        onDragOver={(e) => {
          const current = getActiveDraggedEntry();
          if (!canDropIntoDir(current, rootPath)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          if (!pathsEqual(dragOverDir, rootPath)) {
            setDragOverDir(rootPath);
          }
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node)) return;
          if (pathsEqual(dragOverDir, rootPath)) {
            setDragOverDir(null);
          }
        }}
        onDrop={(e) => void handleDropIntoDir(e, rootPath)}
        className={`min-h-0 flex-1 overflow-auto py-1 ${
          dragOverDir !== null && pathsEqual(dragOverDir, rootPath)
            ? "bg-sky-500/10 ring-1 ring-inset ring-sky-500/30"
            : ""
        }`}
      >
        {filterQuery.trim() ? (
          searchResults.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-zinc-500">
              No matching files for &quot;{filterQuery}&quot;.
            </div>
          ) : (
            searchResults.map((item) => {
              const norm = normalizeWindowsPath(item.path);
              const isActive = pathsEqual(activeTab?.filePath, item.path);
              const isDropTarget =
                item.isDir && dragOverDir !== null && pathsEqual(dragOverDir, norm);
              const onSearchDirDrag = (e: React.DragEvent) => {
                if (!item.isDir) return;
                const current = getActiveDraggedEntry();
                if (!canDropIntoDir(current, norm)) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = "move";
                if (!pathsEqual(dragOverDir, norm)) {
                  setDragOverDir(norm);
                }
              };
              return (
                <div
                  key={item.path}
                  draggable
                  onDragStart={(e) => {
                    e.stopPropagation();
                    startBetterQueryDrag(e.dataTransfer, {
                      type: "workspace-entry",
                      path: item.path,
                      name: item.name,
                      isDir: item.isDir,
                    });
                    setDraggedEntry({
                      path: item.path,
                      name: item.name,
                      isDir: item.isDir,
                    });
                  }}
                  onDragEnd={() => {
                    setDraggedEntry(null);
                    setDragOverDir(null);
                    clearActiveDragPayload();
                  }}
                  onDragEnter={onSearchDirDrag}
                  onDragOver={onSearchDirDrag}
                  onDragLeave={(e) => {
                    if (!item.isDir) return;
                    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                    if (pathsEqual(dragOverDir, norm)) {
                      setDragOverDir(null);
                    }
                  }}
                  onDrop={(e) => {
                    if (!item.isDir) return;
                    void handleDropIntoDir(e, norm);
                  }}
                  onClick={() => {
                    if (item.isDir) {
                      void toggleDir(item.path);
                    } else {
                      void openFileInTab(item.path);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setSelected(item.path, item.isDir);
                    openEntryContextMenu(e, item, 0);
                  }}
                  className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 text-xs ${
                    isDropTarget
                      ? "rounded bg-sky-500/20 text-sky-100 ring-1 ring-inset ring-sky-400"
                      : isActive
                        ? "bg-sky-500/15 text-sky-100"
                        : "text-zinc-300 hover:bg-zinc-900/70"
                  }`}
                >
                  {item.isDir ? (
                    <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                  ) : (
                    <FileIcon entry={item} />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{item.name}</div>
                    <div className="truncate text-[10px] text-zinc-500">
                      {relativePathFrom(item.path, rootPath)}
                    </div>
                  </div>
                </div>
              );
            })
          )
        ) : (
          renderDirChildren(rootPath, 0)
        )}
      </div>

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />

      {/* Delete Confirmation Modal */}
      {pendingDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
          <div className="w-full max-w-sm rounded-xl border border-zinc-800 bg-zinc-950 p-5 text-xs shadow-2xl">
            <h3 className="text-sm font-semibold text-zinc-100">
              Delete {pendingDelete.isDir ? "Folder" : "File"}?
            </h3>
            <p className="mt-2 text-zinc-400">
              Are you sure you want to permanently delete{" "}
              <strong className="text-zinc-100">{pendingDelete.name}</strong>
              {pendingDelete.isDir ? " and all of its contents" : ""}?
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingDelete(null)}
                className="rounded-md px-3 py-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void confirmDelete()}
                className="rounded-md bg-rose-600 px-3.5 py-1.5 font-medium text-white hover:bg-rose-500"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function FileIcon({ entry }: { entry: FsEntry }) {
  if (entry.isSql) {
    return <FileCode2 className="h-3.5 w-3.5 shrink-0 text-sky-400" />;
  }
  if (entry.extension === "json") {
    return <FileJson className="h-3.5 w-3.5 shrink-0 text-amber-400" />;
  }
  return <FileText className="h-3.5 w-3.5 shrink-0 text-zinc-400" />;
}
