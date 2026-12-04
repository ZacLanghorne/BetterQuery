import { open } from "@tauri-apps/plugin-dialog";
import { create } from "zustand";
import {
  isPathInsideDir,
  normalizeWindowsPath,
  parentDirPath,
  pathsEqual,
} from "../lib/path-utils";
import { normalizeIpcError, tauriApi } from "../lib/tauri-api";
import type { FsEntry } from "../types/ipc";
import { useSettingsStore } from "./useSettingsStore";
import { useWorkspaceStore } from "./useWorkspaceStore";

interface FilesState {
  rootPath: string | null;
  expandedDirs: Record<string, boolean>;
  entriesByDir: Record<string, FsEntry[]>;
  loadingDirs: Record<string, boolean>;
  selectedPath: string | null;
  selectedIsDir: boolean;
  filterQuery: string;
  searchResults: FsEntry[];
  error: string | null;

  openFolder: (folderPath: string, persist?: boolean) => Promise<void>;
  pickAndOpenFolder: () => Promise<boolean>;
  pickAndOpenFile: () => Promise<boolean>;
  closeFolder: () => Promise<void>;
  toggleDir: (dirPath: string) => Promise<void>;
  refreshDir: (dirPath: string) => Promise<void>;
  refreshAllOpenDirs: () => Promise<void>;
  collapseAll: () => void;
  setSelected: (path: string | null, isDir: boolean) => void;
  setFilterQuery: (q: string) => Promise<void>;
  createNewFile: (
    parentDir: string,
    rawName: string,
    isSqlScript: boolean
  ) => Promise<FsEntry>;
  createNewFolder: (parentDir: string, rawName: string) => Promise<FsEntry>;
  renameEntry: (entry: FsEntry, newName: string) => Promise<FsEntry>;
  moveEntry: (
    sourcePath: string,
    isDir: boolean,
    targetDir: string
  ) => Promise<FsEntry>;
  deleteEntry: (entry: FsEntry) => Promise<void>;
  revealInExplorer: (path: string) => Promise<void>;
}

export const useFilesStore = create<FilesState>((set, get) => ({
  rootPath: null,
  expandedDirs: {},
  entriesByDir: {},
  loadingDirs: {},
  selectedPath: null,
  selectedIsDir: false,
  filterQuery: "",
  searchResults: [],
  error: null,

  openFolder: async (folderPath, persist = true) => {
    const normalized = normalizeWindowsPath(folderPath);
    set({
      rootPath: normalized,
      expandedDirs: { [normalized]: true },
      entriesByDir: {},
      selectedPath: normalized,
      selectedIsDir: true,
      filterQuery: "",
      searchResults: [],
      error: null,
    });
    await get().refreshDir(normalized);
    if (persist) {
      await useSettingsStore.getState().recordWorkspaceFolder(normalized);
    }
  },

  pickAndOpenFolder: async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "Open Workspace Folder",
      });
      if (typeof selected !== "string") return false;
      await get().openFolder(selected, true);
      return true;
    } catch (err) {
      set({ error: normalizeIpcError(err).message });
      return false;
    }
  },

  pickAndOpenFile: async () => {
    try {
      const selected = await open({
        multiple: false,
        title: "Open SQL or Text File",
        filters: [
          { name: "SQL Scripts", extensions: ["sql", "bqsql"] },
          { name: "All Files", extensions: ["*"] },
        ],
      });
      if (typeof selected !== "string") return false;
      await useWorkspaceStore.getState().openFileInTab(selected);
      return true;
    } catch (err) {
      set({ error: normalizeIpcError(err).message });
      return false;
    }
  },

  closeFolder: async () => {
    set({
      rootPath: null,
      expandedDirs: {},
      entriesByDir: {},
      loadingDirs: {},
      selectedPath: null,
      selectedIsDir: false,
      filterQuery: "",
      searchResults: [],
      error: null,
    });
    await useSettingsStore.getState().recordWorkspaceFolder(null);
  },

  toggleDir: async (dirPath) => {
    const norm = normalizeWindowsPath(dirPath);
    const next = !get().expandedDirs[norm];
    set((prev) => ({
      expandedDirs: { ...prev.expandedDirs, [norm]: next },
      selectedPath: norm,
      selectedIsDir: true,
    }));
    if (next && !get().entriesByDir[norm]) {
      await get().refreshDir(norm);
    }
  },

  refreshDir: async (dirPath) => {
    const norm = normalizeWindowsPath(dirPath);
    set((prev) => ({
      loadingDirs: { ...prev.loadingDirs, [norm]: true },
      error: null,
    }));
    try {
      const entries = await tauriApi.fsListDirectory(norm);
      set((prev) => ({
        entriesByDir: { ...prev.entriesByDir, [norm]: entries },
        loadingDirs: { ...prev.loadingDirs, [norm]: false },
      }));
    } catch (err) {
      set((prev) => ({
        loadingDirs: { ...prev.loadingDirs, [norm]: false },
        error: normalizeIpcError(err).message,
      }));
    }
  },

  refreshAllOpenDirs: async () => {
    const root = get().rootPath;
    if (!root) return;
    const dirsToRefresh = new Set<string>([root]);
    for (const [dir, isOpen] of Object.entries(get().expandedDirs)) {
      if (isOpen) dirsToRefresh.add(dir);
    }
    await Promise.all(
      Array.from(dirsToRefresh).map((dir) => get().refreshDir(dir))
    );
    if (get().filterQuery.trim()) {
      await get().setFilterQuery(get().filterQuery);
    }
  },

  collapseAll: () => {
    const root = get().rootPath;
    set({
      expandedDirs: root ? { [root]: true } : {},
    });
  },

  setSelected: (path, isDir) =>
    set({
      selectedPath: path ? normalizeWindowsPath(path) : null,
      selectedIsDir: isDir,
    }),

  setFilterQuery: async (q) => {
    set({ filterQuery: q });
    const root = get().rootPath;
    if (!root || !q.trim()) {
      set({ searchResults: [] });
      return;
    }
    try {
      const results = await tauriApi.fsSearchFiles(root, q, 120);
      if (get().filterQuery === q) {
        set({ searchResults: results });
      }
    } catch {
      // ignore
    }
  },

  createNewFile: async (parentDir, rawName, isSqlScript) => {
    const trimmed = rawName.trim();
    const finalName =
      isSqlScript && !trimmed.includes(".") ? `${trimmed}.sql` : trimmed;
    const initialContent = finalName.toLowerCase().endsWith(".sql")
      ? `-- ${finalName}\n\n`
      : "";

    const entry = await tauriApi.fsCreateFile(
      parentDir,
      finalName,
      initialContent
    );
    const normParent = normalizeWindowsPath(parentDir);
    set((prev) => ({
      expandedDirs: { ...prev.expandedDirs, [normParent]: true },
      selectedPath: normalizeWindowsPath(entry.path),
      selectedIsDir: false,
    }));
    await get().refreshDir(normParent);
    await useWorkspaceStore.getState().openFileInTab(entry.path);
    return entry;
  },

  createNewFolder: async (parentDir, rawName) => {
    const entry = await tauriApi.fsCreateFolder(parentDir, rawName.trim());
    const normParent = normalizeWindowsPath(parentDir);
    const normNew = normalizeWindowsPath(entry.path);
    set((prev) => ({
      expandedDirs: {
        ...prev.expandedDirs,
        [normParent]: true,
        [normNew]: true,
      },
      selectedPath: normNew,
      selectedIsDir: true,
    }));
    await get().refreshDir(normParent);
    await get().refreshDir(normNew);
    return entry;
  },

  renameEntry: async (entry, newName) => {
    const updated = await tauriApi.fsRenameEntry(entry.path, newName.trim());
    useWorkspaceStore
      .getState()
      .syncRenamedPath(entry.path, updated.path, entry.isDir);
    const parent = parentDirPath(entry.path);
    await get().refreshDir(parent);
    if (get().filterQuery.trim()) {
      await get().setFilterQuery(get().filterQuery);
    }
    if (pathsEqual(get().selectedPath, entry.path)) {
      set({ selectedPath: normalizeWindowsPath(updated.path) });
    }
    return updated;
  },

  moveEntry: async (sourcePath, isDir, targetDir) => {
    const moved = await tauriApi.fsMoveEntry(sourcePath, targetDir);
    useWorkspaceStore
      .getState()
      .syncRenamedPath(sourcePath, moved.path, isDir);

    const oldParent = normalizeWindowsPath(parentDirPath(sourcePath));
    const normTargetDir = normalizeWindowsPath(targetDir);
    const normOldSource = normalizeWindowsPath(sourcePath);
    const normMoved = normalizeWindowsPath(moved.path);

    set((prev) => {
      const nextExpanded: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(prev.expandedDirs)) {
        if (isDir) {
          if (pathsEqual(k, normOldSource)) {
            nextExpanded[normMoved] = v;
            continue;
          }
          if (isPathInsideDir(k, normOldSource)) {
            const baseLen = normOldSource.replace(/\\+$/, "").length;
            const suffix = k.slice(baseLen);
            nextExpanded[`${normMoved}${suffix}`] = v;
            continue;
          }
        }
        nextExpanded[k] = v;
      }
      nextExpanded[normTargetDir] = true;
      return {
        expandedDirs: nextExpanded,
        selectedPath: pathsEqual(prev.selectedPath, sourcePath)
          ? normMoved
          : prev.selectedPath,
      };
    });

    await get().refreshDir(oldParent);
    if (oldParent.toLowerCase() !== normTargetDir.toLowerCase()) {
      await get().refreshDir(normTargetDir);
    }
    if (get().filterQuery.trim()) {
      await get().setFilterQuery(get().filterQuery);
    }
    return moved;
  },

  deleteEntry: async (entry) => {
    await tauriApi.fsDeleteEntry(entry.path);
    useWorkspaceStore.getState().unlinkDeletedPath(entry.path, entry.isDir);
    const parent = parentDirPath(entry.path);
    await get().refreshDir(parent);
    if (get().filterQuery.trim()) {
      await get().setFilterQuery(get().filterQuery);
    }
  },

  revealInExplorer: async (path) => {
    await tauriApi.fsRevealInExplorer(path);
  },
}));
