import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import {
  makeColumnExpandKey,
  makeResourceKey,
} from "../lib/explorer-column-tree";
import { normalizeIpcError, tauriApi } from "../lib/tauri-api";
import type {
  CachedDatasetSummary,
  CachedProjectSummary,
  CachedResourceSummary,
  DiscoveredProject,
  FavouriteFolder,
  FavouriteItem,
  FavouriteKind,
  ObjectInspectorDetail,
  ObjectInspectorTarget,
  ResourceSchemaDetail,
  SearchHit,
  SyncProgressEvent,
} from "../types/ipc";
import { useAuthStore } from "./useAuthStore";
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

export interface ResourceSchemaBucket {
  detail: ResourceSchemaDetail | null;
  loading: boolean;
  error: string | null;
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
  discoveredProjects: DiscoveredProject[];
  discoveringProjects: boolean;
  discoverProjectsError: string | null;
  projectPickerOpen: boolean;
  expandedProjects: Record<string, boolean>;
  expandedDatasets: Record<string, boolean>;
  expandedResources: Record<string, boolean>;
  expandedColumnPaths: Record<string, boolean>;
  datasetsByProject: Record<string, DatasetCacheBucket>;
  resourcesByDataset: Record<string, ResourceCacheBucket>;
  schemasByResource: Record<string, ResourceSchemaBucket>;
  favourites: FavouriteItem[];
  favouriteFolders: FavouriteFolder[];
  selectedResource: SelectedResourceTarget | null;
  syncProgress: SyncProgressEvent | null;
  isSyncing: boolean;
  sidebarFilter: string;
  favouritesFilter: string;
  sidebarSearchHits: SearchHit[];
  searchAllProjects: boolean;
  sidebarSearchingRemote: boolean;
  sidebarSearchNotice: string | null;
  quickSearchOpen: boolean;
  templatePicker: {
    open: boolean;
    initialQuery: string;
    replaceWord: string | null;
  };

  initExplorer: () => Promise<() => void>;
  loadProjects: () => Promise<void>;
  loadDiscoveredProjects: () => Promise<void>;
  discoverProjects: () => Promise<void>;
  setProjectPickerOpen: (open: boolean) => void;
  addProjects: (projectIds: string[], syncNow?: boolean) => Promise<void>;
  removeProject: (projectId: string) => Promise<void>;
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
  toggleResource: (target: SelectedResourceTarget) => Promise<void>;
  loadResourceSchema: (
    target: SelectedResourceTarget,
    forceRefresh?: boolean
  ) => Promise<void>;
  toggleColumnPath: (resourceKey: string, columnPath: string) => void;
  selectResource: (
    target: SelectedResourceTarget,
    forceRefresh?: boolean
  ) => Promise<void>;
  toggleFavourite: (input: {
    kind: FavouriteKind;
    projectId: string;
    datasetId?: string | null;
    resourceName?: string | null;
    label?: string | null;
    folderId?: string | null;
  }) => Promise<void>;
  renameFavourite: (id: string, label: string | null) => Promise<void>;
  moveFavourite: (id: string, folderId: string | null) => Promise<void>;
  createQueryFavourite: (input: {
    label: string;
    sqlText: string;
    folderId?: string | null;
    trigger?: string | null;
  }) => Promise<FavouriteItem>;
  updateQueryFavourite: (input: {
    id: string;
    label: string;
    sqlText: string;
    folderId?: string | null;
    trigger?: string | null;
  }) => Promise<FavouriteItem>;
  deleteFavourite: (id: string) => Promise<void>;
  createFavouriteFolder: (
    name: string,
    parentId?: string | null
  ) => Promise<FavouriteFolder>;
  renameFavouriteFolder: (id: string, name: string) => Promise<void>;
  moveFavouriteFolder: (id: string, parentId: string | null) => Promise<void>;
  deleteFavouriteFolder: (id: string) => Promise<void>;
  setSidebarFilter: (q: string) => Promise<void>;
  setSearchAllProjects: (enabled: boolean) => void;
  setFavouritesFilter: (q: string) => void;
  setQuickSearchOpen: (open: boolean) => void;
  openTemplatePicker: (opts?: {
    initialQuery?: string;
    replaceWord?: string | null;
  }) => void;
  closeTemplatePicker: () => void;
  inspectorStack: ObjectInspectorTarget[];
  inspectorDetail: ObjectInspectorDetail | null;
  inspectorLoading: boolean;
  inspectorError: string | null;
  openObjectInspector: (
    target: ObjectInspectorTarget,
    push?: boolean
  ) => Promise<void>;
  refreshObjectInspector: () => Promise<void>;
  popObjectInspector: () => Promise<void>;
  closeObjectInspector: () => void;
  previewResource: (target: {
    projectId: string;
    datasetId: string;
    resourceName: string;
    resourceType: string;
  }) => Promise<void>;
}

let listenerBound = false;
let inspectorRequestSeq = 0;
let sidebarSearchSeq = 0;
let sidebarRemoteDebounceTimer: ReturnType<typeof setTimeout> | null = null;

export const useExplorerStore = create<ExplorerState>((set, get) => ({
  projects: [],
  discoveredProjects: [],
  discoveringProjects: false,
  discoverProjectsError: null,
  projectPickerOpen: false,
  expandedProjects: {},
  expandedDatasets: {},
  expandedResources: {},
  expandedColumnPaths: {},
  datasetsByProject: {},
  resourcesByDataset: {},
  schemasByResource: {},
  favourites: [],
  favouriteFolders: [],
  selectedResource: null,
  syncProgress: null,
  isSyncing: false,
  sidebarFilter: "",
  favouritesFilter: "",
  sidebarSearchHits: [],
  searchAllProjects: false,
  sidebarSearchingRemote: false,
  sidebarSearchNotice: null,
  quickSearchOpen: false,
  templatePicker: {
    open: false,
    initialQuery: "",
    replaceWord: null,
  },
  inspectorStack: [],
  inspectorDetail: null,
  inspectorLoading: false,
  inspectorError: null,

  initExplorer: async () => {
    await Promise.all([
      get().loadProjects(),
      get().loadDiscoveredProjects(),
      get().loadFavourites(),
    ]);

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

  loadDiscoveredProjects: async () => {
    try {
      const discoveredProjects =
        await tauriApi.explorerListDiscoveredProjects(undefined, 2000);
      set({ discoveredProjects });
    } catch {
      // ignore if profile not ready
    }
  },

  discoverProjects: async () => {
    set({ discoveringProjects: true, discoverProjectsError: null });
    try {
      const discoveredProjects = await tauriApi.explorerDiscoverProjects();
      set({ discoveredProjects, discoveringProjects: false });
      await get().loadProjects();
    } catch (err) {
      set({
        discoveringProjects: false,
        discoverProjectsError: normalizeIpcError(err).message,
      });
    }
  },

  setProjectPickerOpen: (open) => {
    set({ projectPickerOpen: open });
  },

  addProjects: async (projectIds, syncNow = true) => {
    const clean = Array.from(
      new Set(projectIds.map((id) => id.trim()).filter(Boolean))
    );
    if (clean.length === 0) return;

    const updatedProfile = await tauriApi.explorerAddProjects(clean, syncNow);
    useAuthStore.setState({ profile: updatedProfile });
    await get().loadProjects();

    if (clean.length === 1) {
      const addedId = clean[0];
      set((prev) => ({
        expandedProjects: { ...prev.expandedProjects, [addedId]: true },
      }));
      void get().loadDatasets(addedId, false);
    }
  },

  removeProject: async (projectId) => {
    const updatedProfile = await tauriApi.explorerRemoveProject(projectId);
    useAuthStore.setState({ profile: updatedProfile });
    set((prev) => ({
      expandedProjects: { ...prev.expandedProjects, [projectId]: false },
    }));
    await get().loadProjects();
  },

  loadFavourites: async () => {
    try {
      const [favourites, favouriteFolders] = await Promise.all([
        tauriApi.favouritesList(),
        tauriApi.favouriteFoldersList(),
      ]);
      set({ favourites, favouriteFolders });
    } catch {
      // ignore
    }
  },

  toggleProject: async (projectId) => {
    const next = !get().expandedProjects[projectId];
    set((prev) => ({
      expandedProjects: { ...prev.expandedProjects, [projectId]: next },
    }));
    if (!next) return;

    if (!get().datasetsByProject[projectId]) {
      await get().loadDatasets(projectId, false);
    }

    const summary = get().projects.find((p) => p.projectId === projectId);
    if (
      summary &&
      summary.lastSyncedAt === null &&
      summary.datasetCount === 0 &&
      summary.syncStatus !== "syncing" &&
      !get().isSyncing
    ) {
      void get().refreshProject(projectId);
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

  toggleResource: async (target) => {
    const resKey = makeResourceKey(
      target.projectId,
      target.datasetId,
      target.resourceName
    );
    const nextExpanded = !get().expandedResources[resKey];
    set((prev) => ({
      selectedResource: target,
      expandedResources: { ...prev.expandedResources, [resKey]: nextExpanded },
    }));
    if (!nextExpanded) return;

    const bucket = get().schemasByResource[resKey];
    if (!bucket || (!bucket.detail && !bucket.loading) || bucket.error) {
      await get().loadResourceSchema(target, false);
    }
  },

  loadResourceSchema: async (target, forceRefresh = false) => {
    const resKey = makeResourceKey(
      target.projectId,
      target.datasetId,
      target.resourceName
    );
    set((prev) => ({
      schemasByResource: {
        ...prev.schemasByResource,
        [resKey]: {
          detail: prev.schemasByResource[resKey]?.detail ?? null,
          loading: true,
          error: null,
        },
      },
    }));

    try {
      const detail = await tauriApi.explorerGetResourceSchema({
        projectId: target.projectId,
        datasetId: target.datasetId,
        resourceName: target.resourceName,
        resourceType: target.resourceType,
        forceRefresh,
      });
      set((prev) => ({
        schemasByResource: {
          ...prev.schemasByResource,
          [resKey]: { detail, loading: false, error: null },
        },
      }));
    } catch (err) {
      set((prev) => ({
        schemasByResource: {
          ...prev.schemasByResource,
          [resKey]: {
            detail: prev.schemasByResource[resKey]?.detail ?? null,
            loading: false,
            error: normalizeIpcError(err).message,
          },
        },
      }));
    }
  },

  toggleColumnPath: (resourceKey, columnPath) => {
    const key = makeColumnExpandKey(resourceKey, columnPath);
    set((prev) => ({
      expandedColumnPaths: {
        ...prev.expandedColumnPaths,
        [key]: !prev.expandedColumnPaths[key],
      },
    }));
  },

  selectResource: async (target, forceRefresh = false) => {
    const resKey = makeResourceKey(
      target.projectId,
      target.datasetId,
      target.resourceName
    );
    const dKey = dsKey(target.projectId, target.datasetId);

    set((prev) => ({
      selectedResource: target,
      expandedProjects: {
        ...prev.expandedProjects,
        [target.projectId]: true,
      },
      expandedDatasets: {
        ...prev.expandedDatasets,
        [dKey]: true,
      },
      expandedResources: {
        ...prev.expandedResources,
        [resKey]: true,
      },
    }));

    if (!get().datasetsByProject[target.projectId]) {
      await get().loadDatasets(target.projectId, false);
    }
    if (!get().resourcesByDataset[dKey]) {
      await get().loadResources(target.projectId, target.datasetId, false);
    }
    await get().loadResourceSchema(target, forceRefresh);
  },

  toggleFavourite: async (input) => {
    await tauriApi.favouritesToggle(input);
    await get().loadFavourites();
  },

  renameFavourite: async (id, label) => {
    const updated = await tauriApi.favouritesRename(id, label);
    set((prev) => ({
      favourites: prev.favourites.map((f) => (f.id === id ? updated : f)),
    }));
  },

  moveFavourite: async (id, folderId) => {
    const updated = await tauriApi.favouritesMove(id, folderId);
    set((prev) => ({
      favourites: prev.favourites.map((f) => (f.id === id ? updated : f)),
    }));
  },

  createQueryFavourite: async (input) => {
    const created = await tauriApi.favouritesCreateQuery(input);
    set((prev) => ({
      favourites: [created, ...prev.favourites],
    }));
    return created;
  },

  updateQueryFavourite: async (input) => {
    const updated = await tauriApi.favouritesUpdateQuery(input);
    set((prev) => ({
      favourites: prev.favourites.map((f) => (f.id === updated.id ? updated : f)),
    }));
    return updated;
  },

  deleteFavourite: async (id) => {
    await tauriApi.favouritesDelete(id);
    set((prev) => ({
      favourites: prev.favourites.filter((f) => f.id !== id),
    }));
  },

  createFavouriteFolder: async (name, parentId = null) => {
    const created = await tauriApi.favouriteFoldersCreate(name, parentId);
    await get().loadFavourites();
    return created;
  },

  renameFavouriteFolder: async (id, name) => {
    const updated = await tauriApi.favouriteFoldersRename(id, name);
    set((prev) => ({
      favouriteFolders: prev.favouriteFolders.map((folder) =>
        folder.id === id ? updated : folder
      ),
    }));
  },

  moveFavouriteFolder: async (id, parentId) => {
    await tauriApi.favouriteFoldersMove(id, parentId);
    await get().loadFavourites();
  },

  deleteFavouriteFolder: async (id) => {
    await tauriApi.favouriteFoldersDelete(id);
    await get().loadFavourites();
  },

  setSidebarFilter: async (q) => {
    if (sidebarRemoteDebounceTimer) {
      clearTimeout(sidebarRemoteDebounceTimer);
      sidebarRemoteDebounceTimer = null;
    }
    const seq = ++sidebarSearchSeq;
    const trimmed = q.trim();
    const searchAll = get().searchAllProjects;

    if (!trimmed) {
      set({
        sidebarFilter: q,
        sidebarSearchHits: [],
        sidebarSearchingRemote: false,
        sidebarSearchNotice: null,
      });
      return;
    }

    set({
      sidebarFilter: q,
      sidebarSearchingRemote: searchAll && trimmed.length >= 2,
      sidebarSearchNotice: null,
    });

    try {
      const localHits = await tauriApi.explorerSearchResources(q, 150);
      if (seq !== sidebarSearchSeq) return;
      set({ sidebarSearchHits: localHits });
    } catch {
      if (seq !== sidebarSearchSeq) return;
    }

    if (!searchAll || trimmed.length < 2) {
      if (seq === sidebarSearchSeq) {
        set({ sidebarSearchingRemote: false, sidebarSearchNotice: null });
      }
      return;
    }

    sidebarRemoteDebounceTimer = setTimeout(() => {
      sidebarRemoteDebounceTimer = null;
      void tauriApi
        .explorerSearchAllProjects(q, 150)
        .then((res) => {
          if (seq !== sidebarSearchSeq || !get().searchAllProjects) return;
          set({
            sidebarSearchHits: res.hits,
            sidebarSearchingRemote: false,
            sidebarSearchNotice: res.notice,
          });
        })
        .catch((err) => {
          if (seq !== sidebarSearchSeq || !get().searchAllProjects) return;
          set({
            sidebarSearchingRemote: false,
            sidebarSearchNotice: normalizeIpcError(err).message,
          });
        });
    }, 300);
  },

  setSearchAllProjects: (enabled) => {
    set({
      searchAllProjects: enabled,
      sidebarSearchNotice: null,
      sidebarSearchingRemote: false,
    });
    if (
      enabled &&
      get().discoveredProjects.length === 0 &&
      !get().discoveringProjects
    ) {
      void get().discoverProjects();
    }
    const current = get().sidebarFilter;
    if (current.trim().length > 0) {
      void get().setSidebarFilter(current);
    }
  },

  setFavouritesFilter: (q) => set({ favouritesFilter: q }),

  setQuickSearchOpen: (open) => set({ quickSearchOpen: open }),

  openTemplatePicker: (opts) =>
    set({
      templatePicker: {
        open: true,
        initialQuery: opts?.initialQuery ?? "",
        replaceWord: opts?.replaceWord ?? null,
      },
    }),

  closeTemplatePicker: () =>
    set({
      templatePicker: {
        open: false,
        initialQuery: "",
        replaceWord: null,
      },
    }),

  openObjectInspector: async (target, push = false) => {
    const cleanTarget: ObjectInspectorTarget = {
      projectId: target.projectId.trim(),
      datasetId: target.datasetId.trim(),
      resourceName: target.resourceName.trim(),
      resourceType: target.resourceType ?? null,
    };
    const reqId = ++inspectorRequestSeq;

    set((prev) => {
      const top = prev.inspectorStack[prev.inspectorStack.length - 1];
      const sameAsTop =
        top &&
        top.projectId === cleanTarget.projectId &&
        top.datasetId === cleanTarget.datasetId &&
        top.resourceName === cleanTarget.resourceName;

      const nextStack = push
        ? sameAsTop
          ? prev.inspectorStack
          : [...prev.inspectorStack, cleanTarget]
        : [cleanTarget];

      return {
        inspectorStack: nextStack,
        inspectorDetail: sameAsTop ? prev.inspectorDetail : null,
        inspectorLoading: true,
        inspectorError: null,
      };
    });

    try {
      const detail = await tauriApi.explorerInspectObject({
        projectId: cleanTarget.projectId,
        datasetId: cleanTarget.datasetId,
        resourceName: cleanTarget.resourceName,
        resourceType: cleanTarget.resourceType,
      });
      if (inspectorRequestSeq !== reqId) return;
      set({
        inspectorDetail: detail,
        inspectorLoading: false,
        inspectorError: null,
      });
    } catch (err) {
      if (inspectorRequestSeq !== reqId) return;
      set({
        inspectorLoading: false,
        inspectorError: normalizeIpcError(err).message,
      });
    }
  },

  refreshObjectInspector: async () => {
    const stack = get().inspectorStack;
    const top = stack[stack.length - 1];
    if (!top) return;
    await get().openObjectInspector(top, false);
  },

  popObjectInspector: async () => {
    const stack = get().inspectorStack;
    if (stack.length <= 1) {
      get().closeObjectInspector();
      return;
    }
    const nextStack = stack.slice(0, -1);
    const nextTop = nextStack[nextStack.length - 1];
    const reqId = ++inspectorRequestSeq;
    set({
      inspectorStack: nextStack,
      inspectorDetail: null,
      inspectorLoading: true,
      inspectorError: null,
    });
    try {
      const detail = await tauriApi.explorerInspectObject({
        projectId: nextTop.projectId,
        datasetId: nextTop.datasetId,
        resourceName: nextTop.resourceName,
        resourceType: nextTop.resourceType,
      });
      if (inspectorRequestSeq !== reqId) return;
      set({
        inspectorDetail: detail,
        inspectorLoading: false,
        inspectorError: null,
      });
    } catch (err) {
      if (inspectorRequestSeq !== reqId) return;
      set({
        inspectorLoading: false,
        inspectorError: normalizeIpcError(err).message,
      });
    }
  },

  closeObjectInspector: () => {
    inspectorRequestSeq += 1;
    set({
      inspectorStack: [],
      inspectorDetail: null,
      inspectorLoading: false,
      inspectorError: null,
    });
  },

  previewResource: async (target) => {
    const workspace = useWorkspaceStore.getState();
    const activeTabId = workspace.activeTabId;
    const upperType = target.resourceType.toUpperCase();

    // Free zero-cost tabledata.list for native TABLE / SNAPSHOT
    if (upperType === "TABLE" || upperType === "SNAPSHOT") {
      const previewSql = `SELECT *\nFROM \`${target.projectId}.${target.datasetId}.${target.resourceName}\`\nLIMIT 100;\n`;
      try {
        const res = await tauriApi.explorerPreviewTable({
          tabId: activeTabId,
          projectId: target.projectId,
          datasetId: target.datasetId,
          tableName: target.resourceName,
        });
        workspace.setTabPreviewResult(activeTabId, res, previewSql);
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
