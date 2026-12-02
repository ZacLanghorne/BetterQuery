import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { normalizeIpcError, tauriApi } from "../lib/tauri-api";
import type {
  CachedDatasetSummary,
  CachedProjectSummary,
  CachedResourceSummary,
  FavouriteItem,
  FavouriteKind,
  ResourceSchemaDetail,
  SearchHit,
  SyncProgressEvent,
} from "../types/ipc";
import { useWorkspaceStore } from "./useWorkspaceStore";

export interface SelectedResourceTarget {
  projectId: string;
  datasetId: string;
  resourceName: string;
  resourceType: string;
}

interface DatasetCacheBucket {
  items: CachedDatasetSummary[];
  total: number;
  hasMore: boolean;
  loading: boolean;
}

interface ResourceCacheBucket {
  items: CachedResourceSummary[];
  total: number;
  hasMore: boolean;
  loading: boolean;
}

function dsKey(projectId: string, datasetId: string): string {
  return `${projectId}.${datasetId}`;
}

export function mapResourceTypeToFavKind(resourceType: string): FavouriteKind {
  const upper = resourceType.toUpperCase();
  if (upper === "ROUTINE") return "routine";
  if (upper === "VIEW" || upper === "MATERIALIZED_VIEW") return "view";
  return "table";
}

interface ExplorerState {
  projects: CachedProjectSummary[];
  expandedProjects: Record<string, boolean>;
  expandedDatasets: Record<string, boolean>;
  datasetsByProject: Record<string, DatasetCacheBucket>;
  resourcesByDataset: Record<string, ResourceCacheBucket>;
  favourites: FavouriteItem[];
  selectedResource: SelectedResourceTarget | null;
  schemaDetail: ResourceSchemaDetail | null;
  schemaLoading: boolean;
  schemaError: string | null;
  syncProgress: SyncProgressEvent | null;
  isSyncing: boolean;
  sidebarFilter: string;
  sidebarSearchHits: SearchHit[];
  quickSearchOpen: boolean;

  initExplorer: () => Promise<() => void>;
  loadProjects: () => Promise<void>;
  loadFavourites: () => Promise<void>;
  toggleProject: (projectId: string) => Promise<void>;
  loadDatasets: (projectId: string, append?: boolean) => Promise<void>;
  toggleDataset: (projectId: string, datasetId: string) => Promise<void>;
  loadResources: (
    projectId: string,
    datasetId: string,
    append?: boolean
  ) => Promise<void>;
  refreshAll: () => Promise<void>;
  refreshProject: (projectId: string) => Promise<void>;
  refreshDataset: (projectId: string, datasetId: string) => Promise<void>;
  cancelSync: () => Promise<void>;
  selectResource: (
    target: SelectedResourceTarget,
    forceRefresh?: boolean
  ) => Promise<void>;
  clearSelectedResource: () => void;
  toggleFavourite: (input: {
    kind: FavouriteKind;
    projectId: string;
    datasetId?: string | null;
    resourceName?: string | null;
  }) => Promise<void>;
  setSidebarFilter: (q: string) => Promise<void>;
  setQuickSearchOpen: (open: boolean) => void;
  previewResource: (target: {
    projectId: string;
    datasetId: string;
    resourceName: string;
    resourceType: string;
  }) => Promise<void>;
}

let listenerBound = false;

export const useExplorerStore = create<ExplorerState>((set, get) => ({
  projects: [],
  expandedProjects: {},
  expandedDatasets: {},
  datasetsByProject: {},
  resourcesByDataset: {},
  favourites: [],
  selectedResource: null,
  schemaDetail: null,
  schemaLoading: false,
  schemaError: null,
  syncProgress: null,
  isSyncing: false,
  sidebarFilter: "",
  sidebarSearchHits: [],
  quickSearchOpen: false,

  initExplorer: async () => {
    await Promise.all([get().loadProjects(), get().loadFavourites()]);

    if (listenerBound) {
      return () => {};
    }
    listenerBound = true;
    const unlisten = await listen<SyncProgressEvent>(
      "metadata://sync-progress",
      (event) => {
        const payload = event.payload;
        const active =
          payload.phase === "datasets" ||
          payload.phase === "resources" ||
          payload.phase === "pruning";
        set({ syncProgress: payload, isSyncing: active });

        // Refresh project counts & any expanded dataset lists incrementally
        void get().loadProjects();
        if (payload.projectId && get().expandedProjects[payload.projectId]) {
          void get().loadDatasets(payload.projectId, false);
        }
        if (payload.phase === "done" || payload.phase === "cancelled") {
          for (const key of Object.keys(get().expandedDatasets)) {
            if (get().expandedDatasets[key]) {
              const dot = key.indexOf(".");
              if (dot > 0) {
                void get().loadResources(
                  key.slice(0, dot),
                  key.slice(dot + 1),
                  false
                );
              }
            }
          }
          if (get().sidebarFilter.trim()) {
            void get().setSidebarFilter(get().sidebarFilter);
          }
        }
      }
    );

    return () => {
      listenerBound = false;
      unlisten();
    };
  },

  loadProjects: async () => {
    try {
      const projects = await tauriApi.explorerListProjects();
      set({ projects });
    } catch {
      // ignore if profile not ready
    }
  },

  loadFavourites: async () => {
    try {
      const favourites = await tauriApi.favouritesList();
      set({ favourites });
    } catch {
      // ignore
    }
  },

  toggleProject: async (projectId) => {
    const next = !get().expandedProjects[projectId];
    set((prev) => ({
      expandedProjects: { ...prev.expandedProjects, [projectId]: next },
    }));
    if (next && !get().datasetsByProject[projectId]) {
      await get().loadDatasets(projectId, false);
    }
  },

  loadDatasets: async (projectId, append = false) => {
    const existing = get().datasetsByProject[projectId];
    const offset = append && existing ? existing.items.length : 0;

    set((prev) => ({
      datasetsByProject: {
        ...prev.datasetsByProject,
        [projectId]: {
          items: append && existing ? existing.items : [],
          total: existing?.total ?? 0,
          hasMore: existing?.hasMore ?? false,
          loading: true,
        },
      },
    }));

    try {
      const res = await tauriApi.explorerListDatasets({
        projectId,
        offset,
        limit: 500,
      });
      set((prev) => {
        const prevItems = append && existing ? existing.items : [];
        return {
          datasetsByProject: {
            ...prev.datasetsByProject,
            [projectId]: {
              items: [...prevItems, ...res.items],
              total: res.total,
              hasMore: res.hasMore,
              loading: false,
            },
          },
        };
      });
    } catch {
      set((prev) => ({
        datasetsByProject: {
          ...prev.datasetsByProject,
          [projectId]: {
            items: existing?.items ?? [],
            total: existing?.total ?? 0,
            hasMore: existing?.hasMore ?? false,
            loading: false,
          },
        },
      }));
    }
  },

  toggleDataset: async (projectId, datasetId) => {
    const key = dsKey(projectId, datasetId);
    const next = !get().expandedDatasets[key];
    set((prev) => ({
      expandedDatasets: { ...prev.expandedDatasets, [key]: next },
    }));
    if (!next) return;

    // On-demand single-dataset sync if this dataset has never synced its resources
    const dsMeta = get()
      .datasetsByProject[projectId]?.items.find((d) => d.datasetId === datasetId);
    if (dsMeta && dsMeta.resourcesSyncedAt === null) {
      await get().refreshDataset(projectId, datasetId);
    } else if (!get().resourcesByDataset[key]) {
      await get().loadResources(projectId, datasetId, false);
    }
  },

  loadResources: async (projectId, datasetId, append = false) => {
    const key = dsKey(projectId, datasetId);
    const existing = get().resourcesByDataset[key];
    const offset = append && existing ? existing.items.length : 0;

    set((prev) => ({
      resourcesByDataset: {
        ...prev.resourcesByDataset,
        [key]: {
          items: append && existing ? existing.items : [],
          total: existing?.total ?? 0,
          hasMore: existing?.hasMore ?? false,
          loading: true,
        },
      },
    }));

    try {
      const res = await tauriApi.explorerListResources({
        projectId,
        datasetId,
        offset,
        limit: 500,
      });
      set((prev) => {
        const prevItems = append && existing ? existing.items : [];
        return {
          resourcesByDataset: {
            ...prev.resourcesByDataset,
            [key]: {
              items: [...prevItems, ...res.items],
              total: res.total,
              hasMore: res.hasMore,
              loading: false,
            },
          },
        };
      });
    } catch {
      set((prev) => ({
        resourcesByDataset: {
          ...prev.resourcesByDataset,
          [key]: {
            items: existing?.items ?? [],
            total: existing?.total ?? 0,
            hasMore: existing?.hasMore ?? false,
            loading: false,
          },
        },
      }));
    }
  },

  refreshAll: async () => {
    set({
      isSyncing: true,
      syncProgress: {
        scope: "all",
        projectId: null,
        phase: "datasets",
        datasetsTotal: 0,
        datasetsDone: 0,
        resourcesIndexed: 0,
        skippedDatasets: 0,
        message: "Starting metadata sync...",
      },
    });
    try {
      await tauriApi.metadataSyncAll();
    } catch (err) {
      set({
        isSyncing: false,
        syncProgress: {
          scope: "all",
          projectId: null,
          phase: "error",
          datasetsTotal: 0,
          datasetsDone: 0,
          resourcesIndexed: 0,
          skippedDatasets: 0,
          message: normalizeIpcError(err).message,
        },
      });
    }
  },

  refreshProject: async (projectId) => {
    set({
      isSyncing: true,
      syncProgress: {
        scope: "project",
        projectId,
        phase: "datasets",
        datasetsTotal: 0,
        datasetsDone: 0,
        resourcesIndexed: 0,
        skippedDatasets: 0,
        message: `Starting sync for ${projectId}...`,
      },
    });
    try {
      await tauriApi.metadataSyncProject(projectId);
    } catch (err) {
      set({
        isSyncing: false,
        syncProgress: {
          scope: "project",
          projectId,
          phase: "error",
          datasetsTotal: 0,
          datasetsDone: 0,
          resourcesIndexed: 0,
          skippedDatasets: 0,
          message: normalizeIpcError(err).message,
        },
      });
    }
  },

  refreshDataset: async (projectId, datasetId) => {
    const key = dsKey(projectId, datasetId);
    set((prev) => ({
      resourcesByDataset: {
        ...prev.resourcesByDataset,
        [key]: {
          items: prev.resourcesByDataset[key]?.items ?? [],
          total: prev.resourcesByDataset[key]?.total ?? 0,
          hasMore: prev.resourcesByDataset[key]?.hasMore ?? false,
          loading: true,
        },
      },
    }));
    try {
      await tauriApi.metadataSyncDataset(projectId, datasetId);
      await Promise.all([
        get().loadDatasets(projectId, false),
        get().loadResources(projectId, datasetId, false),
        get().loadProjects(),
      ]);
    } catch {
      set((prev) => ({
        resourcesByDataset: {
          ...prev.resourcesByDataset,
          [key]: {
            items: prev.resourcesByDataset[key]?.items ?? [],
            total: prev.resourcesByDataset[key]?.total ?? 0,
            hasMore: prev.resourcesByDataset[key]?.hasMore ?? false,
            loading: false,
          },
        },
      }));
    }
  },

  cancelSync: async () => {
    await tauriApi.metadataSyncCancel().catch(() => false);
  },

  selectResource: async (target, forceRefresh = false) => {
    set({
      selectedResource: target,
      schemaLoading: true,
      schemaError: null,
    });
    try {
      const detail = await tauriApi.explorerGetResourceSchema({
        projectId: target.projectId,
        datasetId: target.datasetId,
        resourceName: target.resourceName,
        resourceType: target.resourceType,
        forceRefresh,
      });
      set({ schemaDetail: detail, schemaLoading: false, schemaError: null });
    } catch (err) {
      set({
        schemaDetail: null,
        schemaLoading: false,
        schemaError: normalizeIpcError(err).message,
      });
    }
  },

  clearSelectedResource: () =>
    set({ selectedResource: null, schemaDetail: null, schemaError: null }),

  toggleFavourite: async (input) => {
    await tauriApi.favouritesToggle(input);
    await get().loadFavourites();
  },

  setSidebarFilter: async (q) => {
    set({ sidebarFilter: q });
    if (!q.trim()) {
      set({ sidebarSearchHits: [] });
      return;
    }
    try {
      const hits = await tauriApi.explorerSearchResources(q, 150);
      if (get().sidebarFilter === q) {
        set({ sidebarSearchHits: hits });
      }
    } catch {
      // ignore
    }
  },

  setQuickSearchOpen: (open) => set({ quickSearchOpen: open }),

  previewResource: async (target) => {
    const workspace = useWorkspaceStore.getState();
    const activeTabId = workspace.activeTabId;
    const upperType = target.resourceType.toUpperCase();

    // Free zero-cost tabledata.list for native TABLE / SNAPSHOT
    if (upperType === "TABLE" || upperType === "SNAPSHOT") {
      try {
        const res = await tauriApi.explorerPreviewTable({
          tabId: activeTabId,
          projectId: target.projectId,
          datasetId: target.datasetId,
          tableName: target.resourceName,
        });
        workspace.setTabPreviewResult(activeTabId, res);
      } catch (err) {
        workspace.setTabRunError(activeTabId, normalizeIpcError(err).message);
      }
      return;
    }

    // Views, Materialized Views, and External Tables execute a LIMIT 100 query in a new tab
    const sql = `SELECT *\nFROM \`${target.projectId}.${target.datasetId}.${target.resourceName}\`\nLIMIT 100;\n`;
    const newTabId = await workspace.createTab(sql, target.resourceName);
    await useWorkspaceStore.getState().executeQuery(newTabId);
  },
}));
