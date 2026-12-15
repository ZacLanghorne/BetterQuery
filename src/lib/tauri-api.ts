import { invoke } from "@tauri-apps/api/core";
import type {
  AdcStatus,
  AllProjectsSearchResponse,
  AppAboutInfo,
  AppSettings,
  BackendErrorPayload,
  CachedColumnInfo,
  CachedDatasetSummary,
  CachedProjectSummary,
  CachedResourceSummary,
  ColumnFilter,
  ColumnDrilldownResult,
  ColumnProfileSummary,
  ColumnProjection,
  ConnectionProfile,
  ConnectionTestResult,
  CopilotChatSendResult,
  CopilotInlineItem,
  CopilotModelInfo,
  CopilotQuotaPayload,
  CopilotSignInInitiateResult,
  CopilotStatusPayload,
  DiscoveredProject,
  DryRunResponse,
  EdaColumnDescriptor,
  EdaCostEstimate,
  EdaEjectSqlKind,
  EdaFilter,
  EdaGroupByRequest,
  EdaGroupByResult,
  EdaPreflightResponse,
  EdaPreviewResult,
  EdaScope,
  EdaSource,
  FavouriteFolder,
  FavouriteItem,
  FavouriteKind,
  FavouritesImportSummary,
  FileReadResult,
  FileStatResult,
  FileWriteResult,
  FsEntry,
  HistoryStatusFilter,
  InspectUploadFileRequest,
  OAuthClientConfig,
  ObjectInspectorDetail,
  PagedResult,
  QueryExecutionResult,
  QueryHistoryEntry,
  QueryHistoryStats,
  QueryParameterInput,
  ResourceSchemaDetail,
  ResultWindowResponse,
  SearchHit,
  SelectionStatsResponse,
  SessionAbortResult,
  SortDirection,
  UpdateCheckResult,
  UploadFilePreview,
  UploadTableRequest,
  UploadTableResult,
  WorkspaceTab,
} from "../types/ipc";

export function normalizeIpcError(err: unknown): BackendErrorPayload {
  if (typeof err === "object" && err !== null && "message" in err && "code" in err) {
    return err as BackendErrorPayload;
  }
  if (typeof err === "string") {
    try {
      const parsed = JSON.parse(err) as BackendErrorPayload;
      if (parsed && typeof parsed.message === "string") {
        return parsed;
      }
    } catch {
      // fall through
    }
    return { code: "IPC_ERROR", message: err };
  }
  if (err instanceof Error) {
    return { code: "ERROR", message: err.message };
  }
  return { code: "UNKNOWN_ERROR", message: String(err) };
}

export const tauriApi = {
  getActiveProfile: () => invoke<ConnectionProfile>("profile_get_active"),
  profilesList: () => invoke<ConnectionProfile[]>("profiles_list"),
  profileSetActive: (profileId: string) =>
    invoke<ConnectionProfile>("profile_set_active", { profileId }),
  profileDelete: (profileId: string) =>
    invoke<ConnectionProfile>("profile_delete", { profileId }),
  saveProfile: (profile: ConnectionProfile) =>
    invoke<ConnectionProfile>("profile_save", { profile }),
  detectAdc: () => invoke<AdcStatus>("auth_detect_adc"),
  gcloudAdcLogin: () => invoke<AdcStatus>("auth_gcloud_adc_login"),
  getOAuthDefaults: () => invoke<OAuthClientConfig>("auth_get_oauth_defaults"),
  testConnection: (profileOverride?: ConnectionProfile) =>
    invoke<ConnectionTestResult>("auth_test_connection", {
      profileOverride: profileOverride ?? null,
    }),
  oauthSignIn: (profileOverride?: ConnectionProfile) =>
    invoke<ConnectionProfile>("auth_oauth_sign_in", {
      profileOverride: profileOverride ?? null,
    }),
  oauthSignOut: () => invoke<ConnectionProfile>("auth_oauth_sign_out"),

  getSettings: () => invoke<AppSettings>("settings_get"),
  updateSettings: (settings: AppSettings) =>
    invoke<AppSettings>("settings_update", { settings }),

  tabsLoad: () => invoke<WorkspaceTab[]>("tabs_load"),
  tabSave: (tab: WorkspaceTab) => invoke<WorkspaceTab>("tab_save", { tab }),
  tabDelete: (tabId: string) => invoke<void>("tab_delete", { tabId }),
  tabsSetActive: (tabId: string) => invoke<void>("tabs_set_active", { tabId }),
  historyList: (
    limit = 100,
    search?: string,
    statusFilter?: HistoryStatusFilter
  ) =>
    invoke<QueryHistoryEntry[]>("history_list", {
      limit,
      search: search ?? null,
      statusFilter:
        statusFilter && statusFilter !== "all" ? statusFilter : null,
    }),
  historyStats: (days: number | null) =>
    invoke<QueryHistoryStats>("history_stats", {
      days,
      tzOffsetSecs: -new Date().getTimezoneOffset() * 60,
    }),
  historyClear: () => invoke<number>("history_clear"),
  setWindowTheme: (theme: string) => invoke<void>("window_set_theme", { theme }),
  windowConfirmClose: () => invoke<void>("window_confirm_close"),
  appGetAboutInfo: () => invoke<AppAboutInfo>("app_get_about_info"),
  appCheckUpdate: () => invoke<UpdateCheckResult>("app_check_update"),
  appLaunchWingetUpgrade: () => invoke<string>("app_launch_winget_upgrade"),

  dryRunQuery: (request: {
    sql: string;
    location?: string | null;
    sessionId?: string | null;
    queryParameters?: QueryParameterInput[];
  }) => invoke<DryRunResponse>("query_dry_run", { request }),

  executeQuery: (request: {
    tabId: string;
    sql: string;
    location?: string | null;
    maxBytesBilled?: number | null;
    rowLimit?: number | null;
    createSession?: boolean;
    sessionId?: string | null;
    useQueryCache?: boolean;
    queryParameters?: QueryParameterInput[];
  }) => invoke<QueryExecutionResult>("query_execute", { request }),

  cancelQuery: (tabId: string) => invoke<boolean>("query_cancel", { tabId }),

  abortSession: (sessionId: string, location: string) =>
    invoke<SessionAbortResult>("session_abort", { sessionId, location }),

  resultsFetchWindow: (params: {
    resultId: string;
    offset: number;
    limit: number;
    sortCol?: number | null;
    sortFieldPath?: string[] | null;
    sortDir?: SortDirection | null;
    filters?: ColumnFilter[];
  }) =>
    invoke<ResultWindowResponse>("results_fetch_window", {
      resultId: params.resultId,
      offset: params.offset,
      limit: params.limit,
      sortCol: params.sortCol ?? null,
      sortFieldPath:
        params.sortFieldPath && params.sortFieldPath.length > 0
          ? params.sortFieldPath
          : null,
      sortDir: params.sortDir ?? null,
      filters: params.filters && params.filters.length > 0 ? params.filters : null,
    }),

  resultsComputeStats: (params: {
    resultId: string;
    minRow: number;
    maxRow: number;
    minCol: number;
    maxCol: number;
    sortCol?: number | null;
    sortFieldPath?: string[] | null;
    sortDir?: SortDirection | null;
    filters?: ColumnFilter[];
    selectedColumns?: ColumnProjection[];
  }) =>
    invoke<SelectionStatsResponse>("results_compute_stats", {
      request: {
        resultId: params.resultId,
        minRow: params.minRow,
        maxRow: params.maxRow,
        minCol: params.minCol,
        maxCol: params.maxCol,
        sortCol: params.sortCol ?? null,
        sortFieldPath: params.sortFieldPath ?? [],
        sortDir: params.sortDir ?? null,
        filters: params.filters && params.filters.length > 0 ? params.filters : null,
        selectedColumns: params.selectedColumns ?? null,
      },
    }),

  resultsExportCsv: (resultId: string, path: string) =>
    invoke<number>("results_export_csv", { resultId, path }),

  resultsExportJson: (resultId: string, path: string, ndjson: boolean) =>
    invoke<number>("results_export_json", { resultId, path, ndjson }),

  resultsEvict: (resultId: string) => invoke<void>("results_evict", { resultId }),

  resultsEvictTab: (tabId: string) => invoke<void>("results_evict_tab", { tabId }),

  // Metadata Indexer & Explorer
  metadataSyncAll: () => invoke<void>("metadata_sync_all"),
  metadataSyncProject: (projectId: string) =>
    invoke<void>("metadata_sync_project", { projectId }),
  metadataSyncDataset: (projectId: string, datasetId: string) =>
    invoke<number>("metadata_sync_dataset", { projectId, datasetId }),
  metadataSyncCancel: () => invoke<boolean>("metadata_sync_cancel"),

  explorerListProjects: () =>
    invoke<CachedProjectSummary[]>("explorer_list_projects"),
  explorerListDiscoveredProjects: (filter?: string, limit = 2000) =>
    invoke<DiscoveredProject[]>("explorer_list_discovered_projects", {
      filter: filter ?? null,
      limit,
    }),
  explorerDiscoverProjects: () =>
    invoke<DiscoveredProject[]>("explorer_discover_projects"),
  explorerAddProjects: (projectIds: string[], syncNow = true) =>
    invoke<ConnectionProfile>("explorer_add_projects", {
      projectIds,
      syncNow,
    }),
  explorerRemoveProject: (projectId: string) =>
    invoke<ConnectionProfile>("explorer_remove_project", { projectId }),
  explorerListDatasets: (params: {
    projectId: string;
    filter?: string;
    offset?: number;
    limit?: number;
  }) =>
    invoke<PagedResult<CachedDatasetSummary>>("explorer_list_datasets", {
      projectId: params.projectId,
      filter: params.filter ?? null,
      offset: params.offset ?? 0,
      limit: params.limit ?? 500,
    }),
  explorerListResources: (params: {
    projectId: string;
    datasetId: string;
    filter?: string;
    offset?: number;
    limit?: number;
  }) =>
    invoke<PagedResult<CachedResourceSummary>>("explorer_list_resources", {
      projectId: params.projectId,
      datasetId: params.datasetId,
      filter: params.filter ?? null,
      offset: params.offset ?? 0,
      limit: params.limit ?? 500,
    }),
  explorerGetResourceSchema: (params: {
    projectId: string;
    datasetId: string;
    resourceName: string;
    resourceType?: string;
    forceRefresh?: boolean;
  }) =>
    invoke<ResourceSchemaDetail>("explorer_get_resource_schema", {
      projectId: params.projectId,
      datasetId: params.datasetId,
      resourceName: params.resourceName,
      resourceType: params.resourceType ?? null,
      forceRefresh: params.forceRefresh ?? false,
    }),
  explorerInspectObject: (params: {
    projectId: string;
    datasetId: string;
    resourceName: string;
    resourceType?: string | null;
  }) =>
    invoke<ObjectInspectorDetail>("explorer_inspect_object", {
      projectId: params.projectId,
      datasetId: params.datasetId,
      resourceName: params.resourceName,
      resourceType: params.resourceType ?? null,
    }),
  explorerGetColumnsBatch: (tables: [string, string, string][]) =>
    invoke<Record<string, CachedColumnInfo[]>>("explorer_get_columns_batch", {
      tables,
    }),
  explorerSearchResources: (query: string, limit = 60) =>
    invoke<SearchHit[]>("explorer_search_resources", { query, limit }),
  explorerSearchAllProjects: (query: string, limit = 100) =>
    invoke<AllProjectsSearchResponse>("explorer_search_all_projects", {
      query,
      limit,
    }),
  explorerPreviewTable: (params: {
    tabId: string;
    projectId: string;
    datasetId: string;
    tableName: string;
  }) =>
    invoke<QueryExecutionResult>("explorer_preview_table", {
      tabId: params.tabId,
      projectId: params.projectId,
      datasetId: params.datasetId,
      tableName: params.tableName,
    }),

  // Favourites
  favouritesList: () => invoke<FavouriteItem[]>("favourites_list"),
  favouritesToggle: (input: {
    kind: FavouriteKind;
    projectId: string;
    datasetId?: string | null;
    resourceName?: string | null;
    label?: string | null;
    folderId?: string | null;
  }) => invoke<boolean>("favourites_toggle", { input }),
  favouritesCreateQuery: (input: {
    label: string;
    sqlText: string;
    folderId?: string | null;
    trigger?: string | null;
  }) => invoke<FavouriteItem>("favourites_create_query", { input }),
  favouritesUpdateQuery: (input: {
    id: string;
    label: string;
    sqlText: string;
    folderId?: string | null;
    trigger?: string | null;
  }) => invoke<FavouriteItem>("favourites_update_query", { input }),
  favouritesDelete: (id: string) => invoke<void>("favourites_delete", { id }),
  favouritesRename: (id: string, label: string | null) =>
    invoke<FavouriteItem>("favourites_rename", { id, label }),
  favouritesMove: (id: string, folderId: string | null) =>
    invoke<FavouriteItem>("favourites_move", { id, folderId }),
  favouriteFoldersList: () =>
    invoke<FavouriteFolder[]>("favourite_folders_list"),
  favouriteFoldersCreate: (name: string, parentId: string | null = null) =>
    invoke<FavouriteFolder>("favourite_folders_create", { name, parentId }),
  favouriteFoldersRename: (id: string, name: string) =>
    invoke<FavouriteFolder>("favourite_folders_rename", { id, name }),
  favouriteFoldersMove: (id: string, parentId: string | null) =>
    invoke<FavouriteFolder>("favourite_folders_move", { id, parentId }),
  favouriteFoldersDelete: (id: string) =>
    invoke<void>("favourite_folders_delete", { id }),
  favouritesExportJson: (filePath: string) =>
    invoke<number>("favourites_export_json", { filePath }),
  favouritesImportJson: (filePath: string) =>
    invoke<FavouritesImportSummary>("favourites_import_json", { filePath }),

  // Filesystem Workspace
  fsListDirectory: (dirPath: string) =>
    invoke<FsEntry[]>("fs_list_directory", { dirPath }),
  fsSearchFiles: (rootPath: string, query: string, limit = 120) =>
    invoke<FsEntry[]>("fs_search_files", { rootPath, query, limit }),
  fsReadFile: (path: string) => invoke<FileReadResult>("fs_read_file", { path }),
  fsWriteFile: (path: string, content: string) =>
    invoke<FileWriteResult>("fs_write_file", { path, content }),
  fsCreateFile: (parentDir: string, name: string, initialContent = "") =>
    invoke<FsEntry>("fs_create_file", { parentDir, name, initialContent }),
  fsCreateFolder: (parentDir: string, name: string) =>
    invoke<FsEntry>("fs_create_folder", { parentDir, name }),
  fsRenameEntry: (oldPath: string, newName: string) =>
    invoke<FsEntry>("fs_rename_entry", { oldPath, newName }),
  fsMoveEntry: (sourcePath: string, targetDir: string) =>
    invoke<FsEntry>("fs_move_entry", { sourcePath, targetDir }),
  fsDeleteEntry: (path: string) => invoke<void>("fs_delete_entry", { path }),
  fsStatFile: (path: string) => invoke<FileStatResult>("fs_stat_file", { path }),
  fsRevealInExplorer: (path: string) =>
    invoke<void>("fs_reveal_in_explorer", { path }),

  // GitHub Copilot LSP Bridge
  copilotStatus: () => invoke<CopilotStatusPayload>("copilot_status"),
  copilotInstallEngine: () =>
    invoke<CopilotStatusPayload>("copilot_install_engine"),
  copilotSignInInitiate: () =>
    invoke<CopilotSignInInitiateResult>("copilot_sign_in_initiate"),
  copilotSignInConfirm: (userCode: string) =>
    invoke<CopilotStatusPayload>("copilot_sign_in_confirm", { userCode }),
  copilotSignOut: () => invoke<CopilotStatusPayload>("copilot_sign_out"),
  copilotStop: () => invoke<void>("copilot_stop"),
  copilotListModels: () => invoke<CopilotModelInfo[]>("copilot_list_models"),
  copilotSyncDocument: (input: {
    uri: string;
    languageId: string;
    version: number;
    text: string;
    schemaTables: [string, string, string][];
  }) => invoke<void>("copilot_sync_document", { input }),
  copilotInlineComplete: (input: {
    tabId: string;
    requestSeq?: number;
    uri: string;
    languageId?: string;
    version: number;
    text?: string;
    schemaTables?: [string, string, string][];
    line: number;
    character: number;
    triggerKind: number;
    tabSize: number;
    insertSpaces: boolean;
    selectedCompletionInfo?: {
      text: string;
      startLine: number;
      startCharacter: number;
      endLine: number;
      endCharacter: number;
    } | null;
  }) => invoke<CopilotInlineItem[]>("copilot_inline_complete", { input }),
  copilotInlineCancel: (tabId: string, requestSeq: number) =>
    invoke<void>("copilot_inline_cancel", { tabId, requestSeq }),
  copilotNotifyAccepted: (input: {
    commandId?: string | null;
    commandArguments?: unknown;
    uri?: string | null;
    acceptedLength?: number | null;
  }) => invoke<void>("copilot_notify_accepted", { input }),
  copilotBuildSchemaContext: (input: {
    tables: [string, string, string][];
    includeViewDefinitions?: boolean | null;
  }) => invoke<string>("copilot_build_schema_context", { input }),
  copilotChatSend: (input: {
    tabId: string;
    conversationId?: string | null;
    prompt: string;
    modelId?: string | null;
  }) => invoke<CopilotChatSendResult>("copilot_chat_send", { input }),
  copilotChatCancel: (tabId: string) =>
    invoke<void>("copilot_chat_cancel", { tabId }),
  copilotChatDestroy: (conversationId: string) =>
    invoke<void>("copilot_chat_destroy", { conversationId }),
  copilotQuota: () => invoke<CopilotQuotaPayload | null>("copilot_quota"),

  uploadInspectFile: (request: InspectUploadFileRequest) =>
    invoke<UploadFilePreview>("upload_inspect_file", { request }),
  uploadTableData: (request: UploadTableRequest) =>
    invoke<UploadTableResult>("upload_table_data", { request }),
  uploadCancel: (uploadId: string) =>
    invoke<boolean>("upload_cancel", { uploadId }),

  // Exploratory Data Analysis (EDA)
  edaPreflight: (sessionId: string, source: EdaSource) =>
    invoke<EdaPreflightResponse>("eda_preflight", { sessionId, source }),
  edaEstimateCost: (args: {
    sessionId: string;
    source: EdaSource;
    resourceType?: string | null;
    location?: string | null;
    scope: EdaScope;
    filters: EdaFilter[];
    allColumns: EdaColumnDescriptor[];
    selectedPaths: string[];
  }) => invoke<EdaCostEstimate>("eda_estimate_cost", args),
  edaProfileColumns: (args: {
    sessionId: string;
    generationId: number;
    source: EdaSource;
    resourceType?: string | null;
    location?: string | null;
    scope: EdaScope;
    filters: EdaFilter[];
    columns: EdaColumnDescriptor[];
  }) => invoke<ColumnProfileSummary[]>("eda_profile_columns", args),
  edaProfileColumnDrilldown: (args: {
    sessionId: string;
    source: EdaSource;
    resourceType?: string | null;
    location?: string | null;
    scope: EdaScope;
    filters: EdaFilter[];
    column: EdaColumnDescriptor;
    existingSummary?: ColumnProfileSummary | null;
    unnestArray: boolean;
  }) => invoke<ColumnDrilldownResult>("eda_profile_column_drilldown", args),
  edaBuildSql: (args: {
    source: EdaSource;
    resourceType?: string | null;
    scope: EdaScope;
    filters: EdaFilter[];
    kind: EdaEjectSqlKind;
  }) => invoke<string>("eda_build_sql", args),
  edaCancel: (sessionId: string) =>
    invoke<number>("eda_cancel", { sessionId }),
  edaEstimateGroupByCost: (args: {
    sessionId: string;
    source: EdaSource;
    resourceType?: string | null;
    location?: string | null;
    scope: EdaScope;
    filters: EdaFilter[];
    request: EdaGroupByRequest;
  }) => invoke<EdaCostEstimate>("eda_estimate_group_by_cost", args),
  edaRunGroupBy: (args: {
    sessionId: string;
    source: EdaSource;
    resourceType?: string | null;
    location?: string | null;
    scope: EdaScope;
    filters: EdaFilter[];
    request: EdaGroupByRequest;
  }) => invoke<EdaGroupByResult>("eda_run_group_by", args),
  edaPreviewRows: (args: {
    sessionId: string;
    source: EdaSource;
    resourceType?: string | null;
    location?: string | null;
    scope: EdaScope;
    filters: EdaFilter[];
    columns: EdaColumnDescriptor[];
    limit: number;
    offset: number;
  }) => invoke<EdaPreviewResult>("eda_preview_rows", args),
};
