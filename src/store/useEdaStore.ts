import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { create } from "zustand";
import {
  buildDefaultMetricAlias,
  shouldAutoRunRemoteProfile,
} from "../lib/eda-helpers";
import { normalizeIpcError, tauriApi } from "../lib/tauri-api";
import type {
  ColumnDrilldownResult,
  ColumnProfileSummary,
  EdaActiveTab,
  EdaAggFunc,
  EdaColumnDescriptor,
  EdaCostEstimate,
  EdaEjectSqlKind,
  EdaFilter,
  EdaGroupByDimension,
  EdaGroupByMetric,
  EdaGroupByRequest,
  EdaGroupByResult,
  EdaPreflightResponse,
  EdaPreviewResult,
  EdaProfileBatchEvent,
  EdaScope,
  EdaSource,
  QueryParameterInput,
} from "../types/ipc";
import { useSettingsStore } from "./useSettingsStore";
import { useWorkspaceStore } from "./useWorkspaceStore";

const WIDE_TABLE_DEFAULT_SELECTION = 15;

let batchUnlisten: UnlistenFn | null = null;
let costEstimateTimer: number | null = null;
let groupByCostTimer: number | null = null;

function createDefaultGroupByMetrics(): EdaGroupByMetric[] {
  return [
    {
      id: "m_rows",
      func: "count_rows",
      columnPath: null,
      dataType: null,
      alias: "row_count",
    },
  ];
}

function createEdaSessionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `eda_${crypto.randomUUID()}`;
  }
  return `eda_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function defaultSelectedColumns(
  preflight: EdaPreflightResponse
): string[] {
  const nonRestricted = preflight.columns
    .filter((c) => !c.isRestricted)
    .map((c) => c.columnPath);
  if (preflight.recommendedScope.mode === "local") {
    return nonRestricted;
  }
  if (nonRestricted.length <= WIDE_TABLE_DEFAULT_SELECTION) {
    return nonRestricted;
  }
  return nonRestricted.slice(0, WIDE_TABLE_DEFAULT_SELECTION);
}

function formatEjectTabTitle(
  preflight: EdaPreflightResponse | null,
  kind: EdaEjectSqlKind
): string {
  const srcName =
    preflight?.sourceLabel?.replace(/`/g, "").split(".").pop() || "EDA";
  switch (kind.kind) {
    case "filtered_data":
      return `EDA: ${srcName}`;
    case "column_profile":
      return `Profile: ${kind.columnPath}`;
    case "anomaly_rows":
      return `Anomalies: ${kind.columnPath}`;
    case "group_by":
      return `EDA Group By: ${srcName}`;
  }
}

export interface EdaState {
  open: boolean;
  activeTab: EdaActiveTab;
  sessionId: string;
  generationId: number;
  source: EdaSource | null;
  preflight: EdaPreflightResponse | null;
  scope: EdaScope | null;
  filters: EdaFilter[];
  filtersDirty: boolean;
  costEstimate: EdaCostEstimate | null;
  estimatingCost: boolean;
  selectedColumnPaths: string[];
  profiles: Record<string, ColumnProfileSummary>;
  profilingPaths: string[];
  batchProgress: { done: number; total: number } | null;
  totalBytesProcessed: number;
  totalEstimatedCostUsd: number;
  profiledRowCount: number | null;
  autoRunSkippedReason: string | null;
  loadingPreflight: boolean;
  profiling: boolean;
  error: string | null;
  resultEvicted: boolean;

  drilldownColumnPath: string | null;
  drilldownResult: ColumnDrilldownResult | null;
  drilldownLoading: boolean;
  drilldownError: string | null;
  drilldownUnnestArray: boolean;

  groupByDimensions: EdaGroupByDimension[];
  groupByMetrics: EdaGroupByMetric[];
  groupByOrderByAlias: string | null;
  groupByOrderDesc: boolean;
  groupByLimit: number;
  groupByCostEstimate: EdaCostEstimate | null;
  groupByEstimatingCost: boolean;
  groupByResult: EdaGroupByResult | null;
  groupByLoading: boolean;
  groupByError: string | null;

  previewResult: EdaPreviewResult | null;
  previewLoading: boolean;
  previewError: string | null;
  previewLimit: number;

  openForTable: (
    projectId: string,
    datasetId: string,
    tableName: string,
    resourceTypeHint?: string | null
  ) => Promise<void>;
  openForResult: (entry: {
    resultId: string;
    sql?: string | null;
    location?: string | null;
    sessionId?: string | null;
    queryParameters?: QueryParameterInput[];
    label?: string | null;
    appliedRowLimit?: number | null;
  }) => Promise<void>;
  openForSql: (args: {
    sql: string;
    location?: string | null;
    sessionId?: string | null;
    queryParameters?: QueryParameterInput[];
    label?: string | null;
  }) => Promise<void>;

  toggleColumnSelection: (columnPath: string) => void;
  selectColumns: (paths: string[]) => void;
  clearColumnSelection: () => void;
  selectAllNonRestricted: () => void;

  updateScope: (partial: Partial<EdaScope>) => void;
  switchToRemote: () => void;
  refreshCostEstimate: () => Promise<void>;
  runProfile: (targetPaths?: string[], replaceExisting?: boolean) => Promise<void>;
  profileSingleColumn: (columnPath: string) => Promise<void>;
  cancelInFlight: () => Promise<void>;

  setActiveTab: (tab: EdaActiveTab) => void;
  addFilter: (filter: Omit<EdaFilter, "id">) => void;
  removeFilter: (id: string) => void;
  clearFilters: () => void;

  addGroupByDimension: (col: EdaColumnDescriptor) => void;
  removeGroupByDimension: (columnPath: string) => void;
  setGroupByDimensionGrain: (columnPath: string, grain: string | null) => void;
  addGroupByMetric: (
    col?: EdaColumnDescriptor | null,
    func?: EdaAggFunc
  ) => void;
  updateGroupByMetric: (
    id: string,
    patch: Partial<Pick<EdaGroupByMetric, "func" | "alias">>
  ) => void;
  removeGroupByMetric: (id: string) => void;
  setGroupBySort: (alias: string | null, desc: boolean) => void;
  setGroupByLimit: (limit: number) => void;
  refreshGroupByCostEstimate: () => Promise<void>;
  runGroupBy: () => Promise<void>;

  loadPreview: (limit?: number) => Promise<void>;

  openColumnDrilldown: (
    columnPath: string,
    unnestArray?: boolean
  ) => Promise<void>;
  closeColumnDrilldown: () => void;

  ejectToSql: (kind: EdaEjectSqlKind) => Promise<void>;
  handleResultTabClosed: (resultIds: string[]) => void;
  close: () => Promise<void>;
}

async function ensureBatchListener(): Promise<void> {
  if (batchUnlisten) {
    batchUnlisten();
    batchUnlisten = null;
  }
  try {
    batchUnlisten = await listen<EdaProfileBatchEvent>(
      "eda://profile-batch",
      (event) => {
        const payload = event.payload;
        const st = useEdaStore.getState();
        if (
          !st.open ||
          payload.sessionId !== st.sessionId ||
          payload.generationId !== st.generationId
        ) {
          return;
        }
        useEdaStore.setState((prev) => {
          const nextProfiles = { ...prev.profiles };
          for (const p of payload.profiles) {
            nextProfiles[p.columnPath] = p;
          }
          return {
            profiles: nextProfiles,
            batchProgress: {
              done: Math.min(payload.batchIndex + 1, payload.totalBatches),
              total: payload.totalBatches,
            },
            totalBytesProcessed:
              prev.totalBytesProcessed + (payload.bytesProcessed ?? 0),
            totalEstimatedCostUsd:
              prev.totalEstimatedCostUsd + (payload.estimatedCostUsd ?? 0),
            profiledRowCount: payload.rowCount ?? prev.profiledRowCount,
          };
        });
      }
    );
  } catch {
    // Non-Tauri environment (e.g. unit tests)
  }
}

export const useEdaStore = create<EdaState>((set, get) => {
  const scheduleCostEstimate = () => {
    if (costEstimateTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(costEstimateTimer);
    }
    if (typeof window === "undefined") {
      void get().refreshCostEstimate();
      return;
    }
    costEstimateTimer = window.setTimeout(() => {
      costEstimateTimer = null;
      void get().refreshCostEstimate();
    }, 220);
  };

  const scheduleGroupByCostEstimate = () => {
    if (groupByCostTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(groupByCostTimer);
    }
    if (typeof window === "undefined") {
      void get().refreshGroupByCostEstimate();
      return;
    }
    groupByCostTimer = window.setTimeout(() => {
      groupByCostTimer = null;
      void get().refreshGroupByCostEstimate();
    }, 220);
  };

  const buildGroupByRequest = (): EdaGroupByRequest => {
    const st = get();
    return {
      dimensions: st.groupByDimensions,
      metrics: st.groupByMetrics,
      orderByAlias: st.groupByOrderByAlias,
      orderDesc: st.groupByOrderDesc,
      limit: st.groupByLimit,
    };
  };

  const handleFiltersChanged = () => {
    const st = get();
    if (!st.scope) return;

    if (st.scope.mode === "local") {
      set({ filtersDirty: false });
      const profiledCols = Object.keys(st.profiles);
      const targetPaths =
        profiledCols.length > 0 ? profiledCols : st.selectedColumnPaths;
      if (targetPaths.length > 0) {
        void get().runProfile(targetPaths, true);
      }
      if (st.drilldownColumnPath) {
        void get().openColumnDrilldown(
          st.drilldownColumnPath,
          st.drilldownUnnestArray
        );
      }
      if (st.groupByResult || st.activeTab === "group_by") {
        void get().runGroupBy();
      }
      if (st.previewResult || st.activeTab === "preview") {
        void get().loadPreview();
      }
    } else {
      if (st.profiling || st.groupByLoading || st.previewLoading) {
        void tauriApi.edaCancel(st.sessionId).catch(() => {});
      }
      set({
        filtersDirty: true,
        profiling: false,
        profilingPaths: [],
        groupByLoading: false,
        previewLoading: false,
      });
      scheduleCostEstimate();
      if (st.activeTab === "group_by") {
        scheduleGroupByCostEstimate();
      }
    }
  };

  const openSource = async (source: EdaSource) => {
    const prev = get();
    if (
      prev.sessionId &&
      (prev.profiling ||
        prev.drilldownLoading ||
        prev.groupByLoading ||
        prev.previewLoading)
    ) {
      void tauriApi.edaCancel(prev.sessionId).catch(() => {});
    }
    if (costEstimateTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(costEstimateTimer);
      costEstimateTimer = null;
    }
    if (groupByCostTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(groupByCostTimer);
      groupByCostTimer = null;
    }

    const sessionId = createEdaSessionId();
    const generationId = prev.generationId + 1;

    set({
      open: true,
      activeTab: "overview",
      sessionId,
      generationId,
      source,
      preflight: null,
      scope: null,
      filters: [],
      filtersDirty: false,
      costEstimate: null,
      estimatingCost: false,
      selectedColumnPaths: [],
      profiles: {},
      profilingPaths: [],
      batchProgress: null,
      totalBytesProcessed: 0,
      totalEstimatedCostUsd: 0,
      profiledRowCount: null,
      autoRunSkippedReason: null,
      loadingPreflight: true,
      profiling: false,
      error: null,
      resultEvicted: false,
      drilldownColumnPath: null,
      drilldownResult: null,
      drilldownLoading: false,
      drilldownError: null,
      drilldownUnnestArray: false,
      groupByDimensions: [],
      groupByMetrics: createDefaultGroupByMetrics(),
      groupByOrderByAlias: null,
      groupByOrderDesc: true,
      groupByLimit: 100,
      groupByCostEstimate: null,
      groupByEstimatingCost: false,
      groupByResult: null,
      groupByLoading: false,
      groupByError: null,
      previewResult: null,
      previewLoading: false,
      previewError: null,
      previewLimit: 100,
    });

    await ensureBatchListener();

    try {
      const preflight = await tauriApi.edaPreflight(sessionId, source);
      const cur = get();
      if (!cur.open || cur.sessionId !== sessionId) return;

      const selectedColumnPaths = defaultSelectedColumns(preflight);
      const threshold =
        useSettingsStore.getState().settings.edaAutoRunMaxBytes ??
        1_073_741_824;
      const autoCheck = shouldAutoRunRemoteProfile(
        preflight,
        preflight.initialCostEstimate,
        threshold
      );

      set({
        preflight,
        scope: preflight.recommendedScope,
        costEstimate: preflight.initialCostEstimate,
        selectedColumnPaths,
        loadingPreflight: false,
        autoRunSkippedReason: autoCheck.autoRun ? null : autoCheck.reason ?? null,
      });

      if (autoCheck.autoRun && selectedColumnPaths.length > 0) {
        await get().runProfile(selectedColumnPaths, true);
      }
    } catch (err) {
      const cur = get();
      if (!cur.open || cur.sessionId !== sessionId) return;
      set({
        loadingPreflight: false,
        error: normalizeIpcError(err).message,
      });
    }
  };

  return {
    open: false,
    activeTab: "overview",
    sessionId: createEdaSessionId(),
    generationId: 0,
    source: null,
    preflight: null,
    scope: null,
    filters: [],
    filtersDirty: false,
    costEstimate: null,
    estimatingCost: false,
    selectedColumnPaths: [],
    profiles: {},
    profilingPaths: [],
    batchProgress: null,
    totalBytesProcessed: 0,
    totalEstimatedCostUsd: 0,
    profiledRowCount: null,
    autoRunSkippedReason: null,
    loadingPreflight: false,
    profiling: false,
    error: null,
    resultEvicted: false,
    drilldownColumnPath: null,
    drilldownResult: null,
    drilldownLoading: false,
    drilldownError: null,
    drilldownUnnestArray: false,
    groupByDimensions: [],
    groupByMetrics: createDefaultGroupByMetrics(),
    groupByOrderByAlias: null,
    groupByOrderDesc: true,
    groupByLimit: 100,
    groupByCostEstimate: null,
    groupByEstimatingCost: false,
    groupByResult: null,
    groupByLoading: false,
    groupByError: null,
    previewResult: null,
    previewLoading: false,
    previewError: null,
    previewLimit: 100,

    openForTable: async (
      projectId,
      datasetId,
      tableName,
      resourceTypeHint = null
    ) => {
      await openSource({
        kind: "table",
        projectId,
        datasetId,
        tableName,
        resourceTypeHint,
      });
    },

    openForResult: async (entry) => {
      await openSource({
        kind: "query_result",
        resultId: entry.resultId,
        sql: entry.sql ?? null,
        location: entry.location ?? null,
        sessionId: entry.sessionId ?? null,
        queryParameters: entry.queryParameters ?? [],
        label: entry.label ?? null,
        appliedRowLimit: entry.appliedRowLimit ?? null,
      });
    },

    openForSql: async (args) => {
      await openSource({
        kind: "query_sql",
        sql: args.sql,
        location: args.location ?? null,
        sessionId: args.sessionId ?? null,
        queryParameters: args.queryParameters ?? [],
        label: args.label ?? null,
      });
    },

    toggleColumnSelection: (columnPath) => {
      const { preflight, selectedColumnPaths, scope } = get();
      const col = preflight?.columns.find((c) => c.columnPath === columnPath);
      if (col?.isRestricted) return;

      const exists = selectedColumnPaths.includes(columnPath);
      const next = exists
        ? selectedColumnPaths.filter((p) => p !== columnPath)
        : [...selectedColumnPaths, columnPath];
      set({ selectedColumnPaths: next });
      if (scope?.mode === "remote") {
        scheduleCostEstimate();
      }
    },

    selectColumns: (paths) => {
      const { preflight, scope } = get();
      const allowed = new Set(
        (preflight?.columns ?? [])
          .filter((c) => !c.isRestricted)
          .map((c) => c.columnPath)
      );
      const deduped = Array.from(new Set(paths.filter((p) => allowed.has(p))));
      set({ selectedColumnPaths: deduped });
      if (scope?.mode === "remote") {
        scheduleCostEstimate();
      }
    },

    clearColumnSelection: () => {
      set({ selectedColumnPaths: [] });
      if (get().scope?.mode === "remote") {
        scheduleCostEstimate();
      }
    },

    selectAllNonRestricted: () => {
      const { preflight, scope } = get();
      const all = (preflight?.columns ?? [])
        .filter((c) => !c.isRestricted)
        .map((c) => c.columnPath);
      set({ selectedColumnPaths: all });
      if (scope?.mode === "remote") {
        scheduleCostEstimate();
      }
    },

    updateScope: (partial) => {
      const st = get();
      if (!st.scope) return;
      if (st.profiling || st.drilldownLoading) {
        void tauriApi.edaCancel(st.sessionId).catch(() => {});
      }
      const nextScope: EdaScope = {
        ...st.scope,
        ...partial,
      };
      set({
        generationId: st.generationId + 1,
        scope: nextScope,
        filtersDirty: false,
        profiles: {},
        profiling: false,
        profilingPaths: [],
        batchProgress: null,
        totalBytesProcessed: 0,
        totalEstimatedCostUsd: 0,
        profiledRowCount: null,
        autoRunSkippedReason: null,
        error: null,
        drilldownColumnPath: null,
        drilldownResult: null,
        drilldownLoading: false,
        drilldownError: null,
        groupByResult: null,
        groupByLoading: false,
        groupByError: null,
        previewResult: null,
        previewLoading: false,
        previewError: null,
      });
      if (nextScope.mode === "remote") {
        scheduleCostEstimate();
        if (st.activeTab === "group_by") {
          scheduleGroupByCostEstimate();
        }
      } else {
        set({
          costEstimate: {
            valid: true,
            totalBytesProcessed: 0,
            estimatedCostUsd: 0,
            error: null,
            requiredPartitionColumn: null,
            restrictedColumns: [],
          },
          groupByCostEstimate: {
            valid: true,
            totalBytesProcessed: 0,
            estimatedCostUsd: 0,
            error: null,
            requiredPartitionColumn: null,
            restrictedColumns: [],
          },
        });
      }
    },

    switchToRemote: () => {
      const st = get();
      if (!st.preflight?.canRunRemote || !st.scope) return;
      get().updateScope({
        mode: "remote",
        sampling: { kind: "full" },
        approximate: true,
      });
    },

    refreshCostEstimate: async () => {
      const { sessionId, source, preflight, scope, filters, selectedColumnPaths } =
        get();
      if (!source || !preflight || !scope || scope.mode !== "remote") {
        return;
      }
      if (selectedColumnPaths.length === 0) {
        set({
          costEstimate: {
            valid: true,
            totalBytesProcessed: 0,
            estimatedCostUsd: 0,
            error: null,
            requiredPartitionColumn: null,
            restrictedColumns: [],
          },
          estimatingCost: false,
        });
        return;
      }

      set({ estimatingCost: true });
      try {
        const estimate = await tauriApi.edaEstimateCost({
          sessionId,
          source,
          resourceType: preflight.resourceType,
          location: preflight.location,
          scope,
          filters,
          allColumns: preflight.columns,
          selectedPaths: selectedColumnPaths,
        });
        const cur = get();
        if (!cur.open || cur.sessionId !== sessionId) return;
        set({ costEstimate: estimate, estimatingCost: false });
      } catch (err) {
        const cur = get();
        if (!cur.open || cur.sessionId !== sessionId) return;
        set({
          estimatingCost: false,
          costEstimate: {
            valid: false,
            totalBytesProcessed: null,
            estimatedCostUsd: null,
            error: normalizeIpcError(err).message,
            requiredPartitionColumn: preflight.partitionField,
            restrictedColumns: [],
          },
        });
      }
    },

    runProfile: async (targetPaths, replaceExisting = true) => {
      const st = get();
      if (!st.source || !st.preflight || !st.scope) return;
      const paths = targetPaths ?? st.selectedColumnPaths;
      const pathSet = new Set(paths);
      const columns: EdaColumnDescriptor[] = st.preflight.columns.filter((c) =>
        pathSet.has(c.columnPath)
      );
      if (columns.length === 0) return;

      if (st.profiling) {
        await tauriApi.edaCancel(st.sessionId).catch(() => {});
      }

      const nextGen = st.generationId + 1;
      set({
        generationId: nextGen,
        profiling: true,
        profilingPaths: columns.map((c) => c.columnPath),
        error: null,
        autoRunSkippedReason: null,
        batchProgress: { done: 0, total: Math.max(1, Math.ceil(columns.length / 15)) },
        ...(replaceExisting
          ? {
              profiles: {},
              totalBytesProcessed: 0,
              totalEstimatedCostUsd: 0,
              profiledRowCount: null,
            }
          : {}),
      });

      try {
        const summaries = await tauriApi.edaProfileColumns({
          sessionId: st.sessionId,
          generationId: nextGen,
          source: st.source,
          resourceType: st.preflight.resourceType,
          location: st.preflight.location,
          scope: st.scope,
          filters: st.filters,
          columns,
        });

        const cur = get();
        if (!cur.open || cur.sessionId !== st.sessionId || cur.generationId !== nextGen) {
          return;
        }
        const merged = { ...cur.profiles };
        for (const s of summaries) {
          merged[s.columnPath] = s;
        }
        set({
          profiles: merged,
          profiling: false,
          profilingPaths: [],
          filtersDirty: false,
          profiledRowCount:
            summaries[0]?.totalRows ?? cur.profiledRowCount,
        });
      } catch (err) {
        const cur = get();
        if (!cur.open || cur.sessionId !== st.sessionId || cur.generationId !== nextGen) {
          return;
        }
        const payload = normalizeIpcError(err);
        if (payload.code === "CANCELLED" || payload.message === "Cancelled") {
          set({ profiling: false, profilingPaths: [] });
          return;
        }
        set({
          profiling: false,
          profilingPaths: [],
          error: payload.message,
        });
      }
    },

    profileSingleColumn: async (columnPath) => {
      const st = get();
      if (!st.selectedColumnPaths.includes(columnPath)) {
        set({ selectedColumnPaths: [...st.selectedColumnPaths, columnPath] });
      }
      await get().runProfile([columnPath], false);
    },

    cancelInFlight: async () => {
      const st = get();
      set({
        generationId: st.generationId + 1,
        profiling: false,
        profilingPaths: [],
        drilldownLoading: false,
        groupByLoading: false,
        previewLoading: false,
      });
      await tauriApi.edaCancel(st.sessionId).catch(() => {});
    },

    setActiveTab: (tab) => {
      set({ activeTab: tab });
      const st = get();
      if (tab === "preview" && !st.previewResult && st.scope?.mode === "local") {
        void get().loadPreview();
      }
      if (tab === "group_by" && st.scope?.mode === "remote") {
        scheduleGroupByCostEstimate();
      }
    },

    addFilter: (filter) => {
      const st = get();
      const duplicate = st.filters.some(
        (f) =>
          f.column === filter.column &&
          f.op === filter.op &&
          (f.min ?? "") === (filter.min ?? "") &&
          (f.max ?? "") === (filter.max ?? "") &&
          f.values.length === filter.values.length &&
          f.values.every((v, idx) => v === filter.values[idx])
      );
      if (duplicate) return;

      const id = `flt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      set({ filters: [...st.filters, { ...filter, id }] });
      handleFiltersChanged();
    },

    removeFilter: (id) => {
      const next = get().filters.filter((f) => f.id !== id);
      set({ filters: next });
      handleFiltersChanged();
    },

    clearFilters: () => {
      if (get().filters.length === 0) return;
      set({ filters: [] });
      handleFiltersChanged();
    },

    addGroupByDimension: (col) => {
      if (col.isRestricted) return;
      const st = get();
      if (
        st.groupByDimensions.length >= 4 ||
        st.groupByDimensions.some((d) => d.columnPath === col.columnPath)
      ) {
        return;
      }
      const upper = col.dataType.toUpperCase();
      const isTemp =
        upper === "DATE" || upper === "DATETIME" || upper === "TIMESTAMP";
      const next: EdaGroupByDimension = {
        columnPath: col.columnPath,
        dataType: col.dataType,
        timeGrain: isTemp ? "DAY" : null,
      };
      set({ groupByDimensions: [...st.groupByDimensions, next] });
      if (st.scope?.mode === "local") {
        void get().runGroupBy();
      } else {
        scheduleGroupByCostEstimate();
      }
    },

    removeGroupByDimension: (columnPath) => {
      const st = get();
      set({
        groupByDimensions: st.groupByDimensions.filter(
          (d) => d.columnPath !== columnPath
        ),
      });
      if (st.scope?.mode === "local") {
        void get().runGroupBy();
      } else {
        scheduleGroupByCostEstimate();
      }
    },

    setGroupByDimensionGrain: (columnPath, grain) => {
      const st = get();
      set({
        groupByDimensions: st.groupByDimensions.map((d) =>
          d.columnPath === columnPath ? { ...d, timeGrain: grain } : d
        ),
      });
      if (st.scope?.mode === "local") {
        void get().runGroupBy();
      } else {
        scheduleGroupByCostEstimate();
      }
    },

    addGroupByMetric: (col, explicitFunc) => {
      if (col?.isRestricted) return;
      const st = get();
      let func: EdaAggFunc = explicitFunc ?? "count_rows";
      if (!explicitFunc && col) {
        const dt = col.dataType.toUpperCase();
        const isNum = [
          "INT64",
          "INTEGER",
          "FLOAT64",
          "FLOAT",
          "NUMERIC",
          "BIGNUMERIC",
          "DECIMAL",
          "BIGDECIMAL",
        ].includes(dt);
        func = isNum ? "sum" : "count_distinct";
      }

      const baseAlias = buildDefaultMetricAlias(func, col?.columnPath ?? null);
      const used = new Set(st.groupByMetrics.map((m) => m.alias.toLowerCase()));
      let alias = baseAlias;
      let suffix = 2;
      while (used.has(alias.toLowerCase())) {
        alias = `${baseAlias}_${suffix}`;
        suffix += 1;
      }

      const nextMetric: EdaGroupByMetric = {
        id: `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        func,
        columnPath: func === "count_rows" ? null : col?.columnPath ?? null,
        dataType: func === "count_rows" ? null : col?.dataType ?? null,
        alias,
      };
      set({ groupByMetrics: [...st.groupByMetrics, nextMetric] });
      if (st.scope?.mode === "local") {
        void get().runGroupBy();
      } else {
        scheduleGroupByCostEstimate();
      }
    },

    updateGroupByMetric: (id, patch) => {
      const st = get();
      set({
        groupByMetrics: st.groupByMetrics.map((m) => {
          if (m.id !== id) return m;
          const nextFunc = patch.func ?? m.func;
          const nextAlias =
            patch.alias ??
            (patch.func
              ? buildDefaultMetricAlias(patch.func, m.columnPath)
              : m.alias);
          return {
            ...m,
            func: nextFunc,
            alias: nextAlias,
          };
        }),
      });
      if (st.scope?.mode === "local") {
        void get().runGroupBy();
      } else {
        scheduleGroupByCostEstimate();
      }
    },

    removeGroupByMetric: (id) => {
      const st = get();
      const remaining = st.groupByMetrics.filter((m) => m.id !== id);
      const nextMetrics =
        remaining.length > 0 ? remaining : createDefaultGroupByMetrics();
      set({ groupByMetrics: nextMetrics });
      if (st.scope?.mode === "local") {
        void get().runGroupBy();
      } else {
        scheduleGroupByCostEstimate();
      }
    },

    setGroupBySort: (alias, desc) => {
      set({ groupByOrderByAlias: alias, groupByOrderDesc: desc });
      if (get().scope?.mode === "local") {
        void get().runGroupBy();
      } else {
        scheduleGroupByCostEstimate();
      }
    },

    setGroupByLimit: (limit) => {
      set({ groupByLimit: limit });
      if (get().scope?.mode === "local") {
        void get().runGroupBy();
      } else {
        scheduleGroupByCostEstimate();
      }
    },

    refreshGroupByCostEstimate: async () => {
      const st = get();
      if (
        !st.source ||
        !st.preflight ||
        !st.scope ||
        st.scope.mode !== "remote" ||
        st.groupByMetrics.length === 0
      ) {
        return;
      }
      set({ groupByEstimatingCost: true });
      try {
        const estimate = await tauriApi.edaEstimateGroupByCost({
          sessionId: st.sessionId,
          source: st.source,
          resourceType: st.preflight.resourceType,
          location: st.preflight.location,
          scope: st.scope,
          filters: st.filters,
          request: buildGroupByRequest(),
        });
        const cur = get();
        if (!cur.open || cur.sessionId !== st.sessionId) return;
        set({ groupByCostEstimate: estimate, groupByEstimatingCost: false });
      } catch (err) {
        const cur = get();
        if (!cur.open || cur.sessionId !== st.sessionId) return;
        set({
          groupByEstimatingCost: false,
          groupByCostEstimate: {
            valid: false,
            totalBytesProcessed: null,
            estimatedCostUsd: null,
            error: normalizeIpcError(err).message,
            requiredPartitionColumn: st.preflight.partitionField,
            restrictedColumns: [],
          },
        });
      }
    },

    runGroupBy: async () => {
      const st = get();
      if (!st.source || !st.preflight || !st.scope) return;
      if (st.groupByMetrics.length === 0) return;
      const reqGen = st.generationId + 1;
      set({
        generationId: reqGen,
        groupByLoading: true,
        groupByError: null,
      });

      try {
        const res = await tauriApi.edaRunGroupBy({
          sessionId: st.sessionId,
          source: st.source,
          resourceType: st.preflight.resourceType,
          location: st.preflight.location,
          scope: st.scope,
          filters: st.filters,
          request: buildGroupByRequest(),
        });
        const cur = get();
        if (!cur.open || cur.sessionId !== st.sessionId || cur.generationId !== reqGen) {
          return;
        }
        set({
          groupByResult: res,
          groupByLoading: false,
          totalBytesProcessed:
            cur.totalBytesProcessed + (res.bytesProcessed ?? 0),
          totalEstimatedCostUsd:
            cur.totalEstimatedCostUsd + (res.estimatedCostUsd ?? 0),
        });
      } catch (err) {
        const cur = get();
        if (!cur.open || cur.sessionId !== st.sessionId || cur.generationId !== reqGen) {
          return;
        }
        const payload = normalizeIpcError(err);
        if (payload.code === "CANCELLED" || payload.message === "Cancelled") {
          set({ groupByLoading: false });
          return;
        }
        set({
          groupByLoading: false,
          groupByError: payload.message,
        });
      }
    },

    loadPreview: async (limit) => {
      const st = get();
      if (!st.source || !st.preflight || !st.scope) return;
      const effLimit = limit ?? st.previewLimit;
      const reqGen = st.generationId + 1;
      set({
        generationId: reqGen,
        previewLimit: effLimit,
        previewLoading: true,
        previewError: null,
      });

      try {
        const res = await tauriApi.edaPreviewRows({
          sessionId: st.sessionId,
          source: st.source,
          resourceType: st.preflight.resourceType,
          location: st.preflight.location,
          scope: st.scope,
          filters: st.filters,
          columns: st.preflight.columns,
          limit: effLimit,
          offset: 0,
        });
        const cur = get();
        if (!cur.open || cur.sessionId !== st.sessionId || cur.generationId !== reqGen) {
          return;
        }
        set({
          previewResult: res,
          previewLoading: false,
          totalBytesProcessed:
            cur.totalBytesProcessed + (res.bytesProcessed ?? 0),
          totalEstimatedCostUsd:
            cur.totalEstimatedCostUsd + (res.estimatedCostUsd ?? 0),
        });
      } catch (err) {
        const cur = get();
        if (!cur.open || cur.sessionId !== st.sessionId || cur.generationId !== reqGen) {
          return;
        }
        const payload = normalizeIpcError(err);
        if (payload.code === "CANCELLED" || payload.message === "Cancelled") {
          set({ previewLoading: false });
          return;
        }
        set({
          previewLoading: false,
          previewError: payload.message,
        });
      }
    },

    openColumnDrilldown: async (columnPath, unnestArray = false) => {
      const st = get();
      if (!st.source || !st.preflight || !st.scope) return;
      const column = st.preflight.columns.find(
        (c) => c.columnPath === columnPath
      );
      if (!column) return;

      if (column.isRestricted) {
        set({
          drilldownColumnPath: columnPath,
          drilldownUnnestArray: false,
          drilldownLoading: false,
          drilldownError:
            "This column is protected by BigQuery Policy Tags and cannot be scanned.",
          drilldownResult: null,
        });
        return;
      }

      const cachedSummary = !unnestArray
        ? st.profiles[columnPath] ?? null
        : null;
      const reqGen = st.generationId;

      set({
        drilldownColumnPath: columnPath,
        drilldownUnnestArray: unnestArray,
        drilldownLoading: true,
        drilldownError: null,
        drilldownResult: null,
      });

      try {
        const result = await tauriApi.edaProfileColumnDrilldown({
          sessionId: st.sessionId,
          source: st.source,
          resourceType: st.preflight.resourceType,
          location: st.preflight.location,
          scope: st.scope,
          filters: st.filters,
          column,
          existingSummary: cachedSummary,
          unnestArray,
        });

        const cur = get();
        if (
          !cur.open ||
          cur.sessionId !== st.sessionId ||
          cur.generationId !== reqGen ||
          cur.drilldownColumnPath !== columnPath
        ) {
          return;
        }

        // On-demand click-to-profile also populates the overview card summary
        const nextProfiles =
          !unnestArray && !cur.profiles[columnPath]
            ? { ...cur.profiles, [columnPath]: result.summary }
            : cur.profiles;

        set({
          profiles: nextProfiles,
          drilldownResult: result,
          drilldownLoading: false,
          totalBytesProcessed:
            cur.totalBytesProcessed + (result.bytesProcessed ?? 0),
          totalEstimatedCostUsd:
            cur.totalEstimatedCostUsd + (result.estimatedCostUsd ?? 0),
          profiledRowCount:
            cur.profiledRowCount ?? result.summary.totalRows ?? null,
        });
      } catch (err) {
        const cur = get();
        if (
          !cur.open ||
          cur.sessionId !== st.sessionId ||
          cur.drilldownColumnPath !== columnPath
        ) {
          return;
        }
        const payload = normalizeIpcError(err);
        if (payload.code === "CANCELLED" || payload.message === "Cancelled") {
          set({ drilldownLoading: false });
          return;
        }
        set({
          drilldownLoading: false,
          drilldownError: payload.message,
        });
      }
    },

    closeColumnDrilldown: () => {
      set({
        drilldownColumnPath: null,
        drilldownResult: null,
        drilldownLoading: false,
        drilldownError: null,
        drilldownUnnestArray: false,
      });
    },

    ejectToSql: async (kind) => {
      const st = get();
      if (!st.source || !st.scope) return;
      const sql = await tauriApi.edaBuildSql({
        source: st.source,
        resourceType: st.preflight?.resourceType ?? null,
        scope: st.scope,
        filters: st.filters,
        kind,
      });
      const title = formatEjectTabTitle(st.preflight, kind);
      await useWorkspaceStore.getState().createTab(sql, title);
      await get().close();
    },

    handleResultTabClosed: (resultIds) => {
      const st = get();
      if (!st.open || st.source?.kind !== "query_result") return;
      if (resultIds.includes(st.source.resultId)) {
        set({ resultEvicted: true });
      }
    },

    close: async () => {
      await get().cancelInFlight();
      if (batchUnlisten) {
        batchUnlisten();
        batchUnlisten = null;
      }
      if (costEstimateTimer !== null && typeof window !== "undefined") {
        window.clearTimeout(costEstimateTimer);
        costEstimateTimer = null;
      }
      if (groupByCostTimer !== null && typeof window !== "undefined") {
        window.clearTimeout(groupByCostTimer);
        groupByCostTimer = null;
      }
      set({
        open: false,
        activeTab: "overview",
        source: null,
        preflight: null,
        scope: null,
        filters: [],
        filtersDirty: false,
        costEstimate: null,
        selectedColumnPaths: [],
        profiles: {},
        profilingPaths: [],
        batchProgress: null,
        profiling: false,
        loadingPreflight: false,
        error: null,
        resultEvicted: false,
        drilldownColumnPath: null,
        drilldownResult: null,
        drilldownLoading: false,
        drilldownError: null,
        groupByDimensions: [],
        groupByMetrics: createDefaultGroupByMetrics(),
        groupByOrderByAlias: null,
        groupByOrderDesc: true,
        groupByLimit: 100,
        groupByCostEstimate: null,
        groupByEstimatingCost: false,
        groupByResult: null,
        groupByLoading: false,
        groupByError: null,
        previewResult: null,
        previewLoading: false,
        previewError: null,
      });
    },
  };
});
