export type AuthType = "adc" | "service_account" | "oauth_pkce";

export interface ConnectionProfile {
  id: string;
  name: string;
  authType: AuthType;
  serviceAccountPath: string | null;
  oauthClientId: string | null;
  oauthClientSecret: string | null;
  oauthAccountEmail: string | null;
  billingProjectId: string;
  defaultLocation: string;
  visibleProjects: string[];
  isActive: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AdcStatus {
  found: boolean;
  sourcePath: string | null;
  credentialType: string | null;
  clientEmail: string | null;
  quotaProjectId: string | null;
  message: string;
}

export interface OAuthClientConfig {
  clientId: string;
  clientSecret: string | null;
  usingDefault: boolean;
}

export interface ConnectionTestResult {
  ok: boolean;
  billingProjectId: string;
  message: string;
  visibleProjectCount: number;
}

export type SqlCaseStyle = "upper" | "lower" | "preserve";
export type FormatterCommaStyle = "trailing" | "leading";

export interface AppSettings {
  costPerTibUsd: number;
  defaultMaxBytesBilled: number | null;
  defaultRowLimit: number | null;
  theme: string;
  lastWorkspaceFolder: string | null;
  recentFolders: string[];
  // Appearance & Editor
  editorFontSize: number;
  editorTabSize: number;
  editorWordWrap: boolean;
  editorShowMinimap: boolean;
  editorFontLigatures: boolean;
  editorAutocomplete: boolean;
  autoCapitalizeKeywords: boolean;
  // SQL Formatter
  formatterKeywordCase: SqlCaseStyle;
  formatterFunctionCase: SqlCaseStyle;
  formatterIndentSize: number;
  formatterCommaStyle: FormatterCommaStyle;
  formatterBreakLogicalOperators: boolean;
  // Query Execution & Cost Safety
  autoDryRun: boolean;
  dryRunDebounceMs: number;
  confirmBeforeExceedingGuard: boolean;
  maxResultTabs: number;
  // Files & Workspace
  autoSaveOnRun: boolean;
  formatOnSave: boolean;
  restoreLastWorkspaceFolder: boolean;
  confirmCloseDirtyTab: boolean;
}

export interface WorkspaceTab {
  id: string;
  profileId: string | null;
  title: string;
  sqlContent: string;
  sortOrder: number;
  location: string;
  maxBytesBilled: number | null;
  rowLimit: number | null;
  filePath: string | null;
  isActive: boolean;
  updatedAt: number;
}

export interface QueryHistoryEntry {
  id: string;
  tabId: string | null;
  jobId: string | null;
  billingProjectId: string;
  location: string | null;
  sessionId: string | null;
  sqlText: string;
  status: "success" | "error" | "cancelled" | string;
  errorMessage: string | null;
  elapsedMs: number;
  bytesProcessed: number | null;
  bytesBilled: number | null;
  cacheHit: boolean;
  estimatedCostUsd: number | null;
  rowCount: number | null;
  startedAt: number;
  finishedAt: number;
}

export interface SqlDiagnostic {
  line: number | null;
  column: number | null;
  message: string;
  reason: string | null;
}

export interface DryRunResponse {
  valid: boolean;
  totalBytesProcessed: number | null;
  estimatedCostUsd: number | null;
  statementType: string | null;
  referencedTables: string[];
  diagnostics: SqlDiagnostic[];
}

export interface ColumnSchema {
  name: string;
  fieldType: string;
  mode: string;
  fields: ColumnSchema[];
}

export interface QueryExecutionResult {
  resultId: string;
  jobId: string;
  billingProjectId: string;
  location: string | null;
  sessionId: string | null;
  elapsedMs: number;
  totalBytesProcessed: number | null;
  totalBytesBilled: number | null;
  cacheHit: boolean;
  estimatedCostUsd: number | null;
  statementType: string | null;
  consoleUrl: string;
  schema: ColumnSchema[];
  rows: unknown[][];
  totalRows: number;
  loadedRows: number;
  truncated: boolean;
  appliedRowLimit: number | null;
}

export interface SessionAbortResult {
  aborted: boolean;
  alreadyExpired: boolean;
  message: string;
}

export type SortDirection = "asc" | "desc";

export interface ColumnFilter {
  colIdx: number;
  query: string;
}

export interface IndexedRow {
  rowIndex: number;
  values: unknown[];
}

export interface ResultWindowResponse {
  resultId: string;
  offset: number;
  limit: number;
  totalLoadedRows: number;
  filteredRows: number;
  rows: IndexedRow[];
}

export interface ColumnSelectionStats {
  colIdx: number;
  columnName: string;
  fieldType: string;
  totalCells: number;
  nonNullCount: number;
  nullCount: number;
  numericCount: number;
  distinctCount: number;
  distinctTruncated: boolean;
  sum: number | null;
  avg: number | null;
  min: number | null;
  max: number | null;
}

export interface SelectionStatsResponse {
  selectedRows: number;
  selectedCols: number;
  totalCells: number;
  nonNullCount: number;
  nullCount: number;
  numericCount: number;
  distinctCount: number;
  distinctTruncated: boolean;
  sum: number | null;
  avg: number | null;
  min: number | null;
  max: number | null;
  perColumn: ColumnSelectionStats[];
}

export interface CachedProjectSummary {
  projectId: string;
  friendlyName: string | null;
  lastSyncedAt: number | null;
  syncStatus: string;
  syncError: string | null;
  datasetCount: number;
  resourceCount: number;
}

export interface CachedDatasetSummary {
  projectId: string;
  datasetId: string;
  location: string | null;
  description: string | null;
  lastSyncedAt: number;
  resourcesSyncedAt: number | null;
  resourceCount: number;
}

export type ResourceType =
  | "TABLE"
  | "VIEW"
  | "MATERIALIZED_VIEW"
  | "EXTERNAL"
  | "SNAPSHOT"
  | "ROUTINE";

export interface CachedResourceSummary {
  projectId: string;
  datasetId: string;
  resourceName: string;
  resourceType: ResourceType | string;
  routineType: string | null;
  description: string | null;
  numRows: number | null;
  numBytes: number | null;
  partitioningInfo: string | null;
  clusteringFields: string[];
  schemaLoadedAt: number | null;
  lastSyncedAt: number;
}

export interface CachedColumnInfo {
  columnPath: string;
  ordinalPos: number;
  dataType: string;
  mode: string;
  description: string | null;
}

export interface ResourceSchemaDetail {
  resource: CachedResourceSummary;
  columns: CachedColumnInfo[];
}

export interface SearchHit {
  fqn: string;
  projectId: string;
  datasetId: string;
  resourceName: string;
  resourceType: string;
  description: string | null;
  isFavourite: boolean;
  score: number;
}

export interface PagedResult<T> {
  items: T[];
  total: number;
  hasMore: boolean;
}

export interface SyncProgressEvent {
  scope: string;
  projectId: string | null;
  phase: "datasets" | "resources" | "pruning" | "done" | "cancelled" | "error" | string;
  datasetsTotal: number;
  datasetsDone: number;
  resourcesIndexed: number;
  skippedDatasets: number;
  message: string;
}

export type FavouriteKind =
  | "project"
  | "dataset"
  | "table"
  | "view"
  | "routine"
  | "query";

export interface FavouriteFolder {
  id: string;
  name: string;
  parentId: string | null;
  sortOrder: number;
  createdAt: number;
}

export interface FavouriteItem {
  id: string;
  kind: FavouriteKind | string;
  projectId: string;
  datasetId: string | null;
  resourceName: string | null;
  label: string | null;
  folderId: string | null;
  resourceType: string | null;
  sqlText: string | null;
  createdAt: number;
}

export interface FsEntry {
  name: string;
  path: string;
  isDir: boolean;
  extension: string | null;
  sizeBytes: number | null;
  modifiedAt: number | null;
  isSql: boolean;
}

export interface FileReadResult {
  path: string;
  name: string;
  content: string;
  modifiedAt: number | null;
  sizeBytes: number;
}

export interface FileWriteResult {
  path: string;
  name: string;
  modifiedAt: number | null;
  sizeBytes: number;
}

export interface FileStatResult {
  exists: boolean;
  modifiedAt: number | null;
  sizeBytes: number | null;
}

export interface BackendErrorPayload {
  code: string;
  message: string;
  details?: SqlDiagnostic[] | unknown;
}
