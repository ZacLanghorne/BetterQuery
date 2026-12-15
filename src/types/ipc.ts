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
export type ColumnAutocompleteOrder = "schema" | "alphabetical";
export type CopilotInlineTriggerMode = "auto" | "manual";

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
  autocompleteColumnOrder: ColumnAutocompleteOrder;
  autocompleteDebounceMs: number;
  autoCapitalizeKeywords: boolean;
  editorRenderMarkdown: boolean;
  // SQL Formatter
  formatterKeywordCase: SqlCaseStyle;
  formatterFunctionCase: SqlCaseStyle;
  formatterIndentSize: number;
  formatterCommaStyle: FormatterCommaStyle;
  formatterBreakLogicalOperators: boolean;
  formatterCustomConfig: string | null;
  // Query Execution & Cost Safety
  autoDryRun: boolean;
  dryRunDebounceMs: number;
  confirmBeforeExceedingGuard: boolean;
  maxResultTabs: number;
  edaAutoRunMaxBytes: number;
  // Files & Workspace
  autoSaveOnRun: boolean;
  formatOnSave: boolean;
  restoreLastWorkspaceFolder: boolean;
  confirmCloseDirtyTab: boolean;
  // Updates
  autoCheckUpdates: boolean;
  skippedUpdateVersion: string | null;
  // GitHub Copilot
  copilotEnabled: boolean;
  copilotInlineEnabled: boolean;
  copilotInlineTriggerMode: CopilotInlineTriggerMode;
  copilotInlineDebounceMs: number;
  copilotChatModel: string | null;
  copilotShareSchemaContext: boolean;
  copilotIncludeViewDefinitions: boolean;
  copilotEnterpriseUri: string | null;
  copilotServerPath: string | null;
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

export interface HistoryWindowSummary {
  runCount: number;
  successCount: number;
  errorCount: number;
  cancelledCount: number;
  cacheHitCount: number;
  totalBytesProcessed: number;
  totalBytesBilled: number;
  totalCostUsd: number;
  avgElapsedMs: number;
}

export type HistoryStatusFilter =
  | "all"
  | "success"
  | "error"
  | "cancelled"
  | "cached";

export interface DailyHistoryPoint {
  date: string;
  runCount: number;
  successCount: number;
  errorCount: number;
  cacheHitCount: number;
  bytesProcessed: number;
  bytesBilled: number;
  costUsd: number;
}

export interface HourlyHistoryPoint {
  hour: number;
  label: string;
  runCount: number;
  successCount: number;
  errorCount: number;
  cacheHitCount: number;
  bytesProcessed: number;
  bytesBilled: number;
  costUsd: number;
}

export interface ProjectHistoryBreakdown {
  billingProjectId: string;
  runCount: number;
  bytesProcessed: number;
  bytesBilled: number;
  costUsd: number;
  cacheHitCount: number;
}

export interface QueryHistoryStats {
  rangeDays: number | null;
  today: HistoryWindowSummary;
  last7Days: HistoryWindowSummary;
  last30Days: HistoryWindowSummary;
  allTime: HistoryWindowSummary;
  selectedRange: HistoryWindowSummary;
  daily: DailyHistoryPoint[];
  todayHourly: HourlyHistoryPoint[];
  byProject: ProjectHistoryBreakdown[];
  heaviestQueries: QueryHistoryEntry[];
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
  querySql?: string | null;
  childResults?: QueryExecutionResult[];
}

export interface SessionAbortResult {
  aborted: boolean;
  alreadyExpired: boolean;
  message: string;
}

export type SortDirection = "asc" | "desc";

export interface ColumnFilter {
  colIdx: number;
  fieldPath?: string[];
  query: string;
}

export interface ColumnProjection {
  colIdx: number;
  fieldPath?: string[];
  label?: string;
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
  median: number | null;
  stdDev: number | null;
  min: number | null;
  max: number | null;
  columnTotalSum: number | null;
  pctOfColumnTotal: number | null;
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
  median: number | null;
  stdDev: number | null;
  min: number | null;
  max: number | null;
  columnTotalSum: number | null;
  pctOfColumnTotal: number | null;
  totalVisibleRows: number;
  columnTotalTruncated: boolean;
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

export interface DiscoveredProject {
  projectId: string;
  friendlyName: string | null;
  numericId: string | null;
  discoveredAt: number;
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

export interface StorageBreakdown {
  activeLogicalBytes: number | null;
  longTermLogicalBytes: number | null;
  activePhysicalBytes: number | null;
  longTermPhysicalBytes: number | null;
}

export interface UnderlyingTableRef {
  projectId: string;
  datasetId: string;
  resourceName: string;
}

export interface ObjectInspectorTarget {
  projectId: string;
  datasetId: string;
  resourceName: string;
  resourceType?: string | null;
}

export interface InspectedColumn {
  columnPath: string;
  name: string;
  depth: number;
  dataType: string;
  formattedType: string;
  mode: string;
  description: string | null;
  defaultValueExpression: string | null;
  collation: string | null;
  isPartitionColumn: boolean;
  partitionKind: string | null;
  clusterOrder: number | null;
  isRestricted: boolean;
  policyTags: string[];
  isPrimaryKey: boolean;
  isForeignKey: boolean;
}

export interface ObjectInspectorDetail {
  projectId: string;
  datasetId: string;
  resourceName: string;
  resourceType: string;
  routineType: string | null;
  friendlyName: string | null;
  description: string | null;
  location: string | null;
  creationTimeMs: number | null;
  lastModifiedTimeMs: number | null;
  expirationTimeMs: number | null;
  numRows: number | null;
  numBytes: number | null;
  storage: StorageBreakdown;
  partitioningInfo: string | null;
  partitionField: string | null;
  requirePartitionFilter: boolean;
  clusteringFields: string[];
  labels: [string, string][];
  columns: InspectedColumn[];
  ddl: string;
  viewQuery: string | null;
  viewUseLegacySql: boolean | null;
  materializedViewEnableRefresh: boolean | null;
  materializedViewRefreshIntervalMs: number | null;
  materializedViewLastRefreshTimeMs: number | null;
  externalSourceFormat: string | null;
  externalSourceUris: string[];
  snapshotBaseTable: UnderlyingTableRef | null;
  snapshotTime: string | null;
  routineLanguage: string | null;
  routineReturnType: string | null;
  routineDeterminism: string | null;
  underlyingTables: UnderlyingTableRef[];
  underlyingTablesSource: string | null;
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

export interface AllProjectsSearchResponse {
  hits: SearchHit[];
  source: string;
  notice: string | null;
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
  trigger: string | null;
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

export interface CopilotStatusPayload {
  engineInstalled: boolean;
  engineSource: string | null;
  enginePath: string | null;
  nodeVersion: string | null;
  running: boolean;
  authStatus: string;
  username: string | null;
  enterpriseUri: string | null;
  error: string | null;
}

export interface CopilotSignInInitiateResult {
  status: string;
  userCode: string | null;
  verificationUri: string | null;
  expiresIn: number | null;
  username: string | null;
}

export interface CopilotModelInfo {
  id: string;
  name: string;
  scopes: string[];
  preview: boolean;
  isChatDefault?: boolean;
  isChatFallback?: boolean;
  billingMultiplier?: number | null;
  isPremium?: boolean | null;
}

export interface CopilotSelectedCompletionInfo {
  text: string;
  startLine: number;
  startCharacter: number;
  endLine: number;
  endCharacter: number;
}

export interface CopilotInlineItem {
  insertText: string;
  startLine: number;
  startCharacter: number;
  endLine: number;
  endCharacter: number;
  commandId: string | null;
  commandArguments: unknown;
}

export interface CopilotChatSendResult {
  conversationId: string;
  turnId: string;
  reply: string;
  modelName?: string | null;
  creditsUsed?: number | null;
  billingMultiplier?: number | null;
}

export interface CopilotProgressEvent {
  conversationId: string;
  turnId: string;
  kind: string;
  delta: string | null;
  fullText: string;
  error: string | null;
}

export interface CopilotInstallStatusEvent {
  phase: string;
  message: string;
}

export interface CopilotServerStatusEvent {
  status: string;
  message: string | null;
}

export interface CopilotQuotaBucket {
  percentRemaining: number;
  percentUsed: number;
  unlimited: boolean;
  overagePermitted: boolean;
  overageCount: number | null;
  entitlement: number | null;
  used: number | null;
  quotaRemaining: number | null;
}

export interface CopilotQuotaPayload {
  copilotPlan: string | null;
  resetDate: string | null;
  tokenBasedBilling: boolean;
  premiumInteractions: CopilotQuotaBucket | null;
  chat: CopilotQuotaBucket | null;
  completions: CopilotQuotaBucket | null;
}

export interface QueryParameterInput {
  name: string;
  paramType: string;
  value: string;
}

export type InstallChannel = "msstore" | "unpackaged";

export interface AppAboutInfo {
  version: string;
  platform: string;
  arch: string;
  repositoryUrl: string;
  releasesUrl: string;
  issuesUrl: string;
  privacyPolicyUrl: string;
  installChannel: InstallChannel;
  wingetPackageId: string;
  wingetUpgradeCommand: string;
  storeUrl: string | null;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseUrl: string;
  releaseName: string | null;
  publishedAt: string | null;
  releaseNotes: string | null;
}

export interface FavouritesImportSummary {
  foldersImported: number;
  foldersReused: number;
  favouritesImported: number;
  favouritesSkipped: number;
}

export type UploadSourceFormat = "csv" | "excel" | "parquet";
export type UploadDestinationKind = "session_temp" | "permanent";
export type UploadWriteDisposition =
  | "WRITE_EMPTY"
  | "WRITE_TRUNCATE"
  | "WRITE_APPEND";

export interface CsvUploadOptions {
  fieldDelimiter: string;
  skipLeadingRows: number;
  quote: string;
  allowQuotedNewlines: boolean;
  allowJaggedRows: boolean;
  maxBadRecords: number;
  encoding: string;
}

export interface InspectUploadFileRequest {
  filePath: string;
  formatOverride?: UploadSourceFormat | null;
  sheetName?: string | null;
  csvOptions?: CsvUploadOptions | null;
}

export interface UploadFilePreview {
  filePath: string;
  fileName: string;
  sizeBytes: number;
  detectedFormat: UploadSourceFormat;
  suggestedTableName: string;
  sheetNames: string[];
  selectedSheet: string | null;
  headers: string[];
  previewRows: string[][];
  truncatedPreview: boolean;
  note: string | null;
}

export interface UploadTableRequest {
  uploadId: string;
  filePath: string;
  sourceFormat: UploadSourceFormat;
  destinationKind: UploadDestinationKind;
  projectId?: string | null;
  datasetId?: string | null;
  tableId: string;
  location?: string | null;
  sessionId?: string | null;
  writeDisposition: UploadWriteDisposition;
  sheetName?: string | null;
  excelHasHeader?: boolean | null;
  csvOptions?: CsvUploadOptions | null;
}

export interface UploadProgressEvent {
  uploadId: string;
  phase:
    | "bootstrapping_session"
    | "converting_excel"
    | "uploading"
    | "loading"
    | string;
  bytesUploaded: number;
  totalBytes: number;
  message: string;
}

export interface UploadTableResult {
  uploadId: string;
  jobId: string;
  billingProjectId: string;
  destinationKind: UploadDestinationKind;
  projectId: string;
  datasetId: string;
  tableId: string;
  fqn: string;
  location: string | null;
  sessionId: string | null;
  sessionCreated: boolean;
  outputRows: number | null;
  outputBytes: number | null;
  badRecords: number | null;
  elapsedMs: number;
  consoleUrl: string;
}

// --- Exploratory Data Analysis (EDA) ---

export type EdaSource =
  | {
      kind: "table";
      projectId: string;
      datasetId: string;
      tableName: string;
      resourceTypeHint?: string | null;
    }
  | {
      kind: "query_result";
      resultId: string;
      sql?: string | null;
      location?: string | null;
      sessionId?: string | null;
      queryParameters?: QueryParameterInput[];
      label?: string | null;
      appliedRowLimit?: number | null;
    }
  | {
      kind: "query_sql";
      sql: string;
      location?: string | null;
      sessionId?: string | null;
      queryParameters?: QueryParameterInput[];
      label?: string | null;
    };

export type EdaExecutionMode = "local" | "remote";

export type EdaSamplingConfig =
  | { kind: "full" }
  | { kind: "table_sample"; percent: number }
  | { kind: "row_limit"; limit: number };

export interface EdaPartitionFilter {
  column: string;
  fieldType: string;
  start?: string | null;
  end?: string | null;
}

export interface EdaScope {
  mode: EdaExecutionMode;
  sampling: EdaSamplingConfig;
  partitionFilter?: EdaPartitionFilter | null;
  approximate: boolean;
}

export type EdaFilterOp =
  | "eq"
  | "neq"
  | "in"
  | "not_in"
  | "is_null"
  | "is_not_null"
  | "range"
  | "contains"
  | "is_empty_string"
  | "has_whitespace";

export interface EdaFilter {
  id: string;
  column: string;
  fieldType: string;
  op: EdaFilterOp;
  values: string[];
  min?: string | null;
  max?: string | null;
}

export interface EdaColumnDescriptor {
  columnPath: string;
  displayName: string;
  dataType: string;
  mode: string;
  description: string | null;
  isPartitionColumn: boolean;
  partitionKind: string | null;
  clusterOrder: number | null;
  isRestricted: boolean;
  isNestedLeaf: boolean;
  arrayElementType: string | null;
}

export type QualityAlertKind =
  | "all_null"
  | "high_null"
  | "empty_strings"
  | "whitespace_padding"
  | "constant_value"
  | "high_cardinality"
  | "potential_duplicate_key"
  | "sentinel_values"
  | "numeric_outliers";

export interface QualityAlert {
  kind: QualityAlertKind;
  severity: "info" | "warn" | "error" | string;
  label: string;
  detail: string;
  count: number | null;
  pct: number | null;
}

export interface HistogramBin {
  low: number;
  high: number;
  count: number;
}

export interface CategoryFrequency {
  value: string;
  count: number;
  pct: number;
}

export interface TimeSeriesBucket {
  bucket: string;
  count: number;
}

export interface ColumnProfileSummary {
  columnPath: string;
  dataType: string;
  mode: string;
  totalRows: number;
  nonNullCount: number;
  nullCount: number;
  nullPct: number;
  distinctCount: number | null;
  distinctIsApprox: boolean;
  duplicateCount: number | null;
  minStr: string | null;
  maxStr: string | null;
  mean: number | null;
  stdDev: number | null;
  p5: number | null;
  p25: number | null;
  median: number | null;
  p75: number | null;
  p95: number | null;
  zeroCount: number | null;
  negativeCount: number | null;
  emptyStringCount: number | null;
  whitespaceCount: number | null;
  minLen: number | null;
  avgLen: number | null;
  maxLen: number | null;
  trueCount: number | null;
  falseCount: number | null;
  arrayEmptyCount: number | null;
  arrayLenMin: number | null;
  arrayLenAvg: number | null;
  arrayLenMedian: number | null;
  arrayLenMax: number | null;
  topValues: CategoryFrequency[];
  miniBins: HistogramBin[];
  alerts: QualityAlert[];
  error: string | null;
  isRestricted: boolean;
}

export interface ColumnDrilldownResult {
  columnPath: string;
  dataType: string;
  mode: string;
  summary: ColumnProfileSummary;
  histogram: HistogramBin[];
  topValues: CategoryFrequency[];
  otherCount: number;
  timeSeries: TimeSeriesBucket[];
  timeGranularity: string | null;
  unnested: boolean;
  bytesProcessed: number | null;
  estimatedCostUsd: number | null;
  elapsedMs: number;
}

export interface EdaCostEstimate {
  valid: boolean;
  totalBytesProcessed: number | null;
  estimatedCostUsd: number | null;
  error: string | null;
  requiredPartitionColumn: string | null;
  restrictedColumns: string[];
}

export interface EdaPreflightResponse {
  sourceLabel: string;
  resourceType: string;
  canRunLocal: boolean;
  canRunRemote: boolean;
  isLocalComplete: boolean;
  loadedRows: number | null;
  estimatedRows: number | null;
  estimatedBytes: number | null;
  location: string | null;
  partitionField: string | null;
  partitionFieldType: string | null;
  partitioningInfo: string | null;
  requirePartitionFilter: boolean;
  clusteringFields: string[];
  metadataAdvisory: string | null;
  columns: EdaColumnDescriptor[];
  recommendedScope: EdaScope;
  initialCostEstimate: EdaCostEstimate | null;
}

export interface EdaProfileBatchEvent {
  sessionId: string;
  generationId: number;
  batchIndex: number;
  totalBatches: number;
  profiles: ColumnProfileSummary[];
  bytesProcessed: number | null;
  estimatedCostUsd: number | null;
  rowCount: number | null;
}

export type EdaAggFunc =
  | "count_rows"
  | "count_non_null"
  | "count_distinct"
  | "sum"
  | "avg"
  | "min"
  | "max";

export interface EdaGroupByDimension {
  columnPath: string;
  dataType: string;
  timeGrain?: string | null;
}

export interface EdaGroupByMetric {
  id: string;
  func: EdaAggFunc;
  columnPath?: string | null;
  dataType?: string | null;
  alias: string;
}

export interface EdaGroupByRequest {
  dimensions: EdaGroupByDimension[];
  metrics: EdaGroupByMetric[];
  orderByAlias?: string | null;
  orderDesc: boolean;
  limit: number;
}

export interface EdaGroupByResult {
  columns: ColumnSchema[];
  rows: unknown[][];
  totalGroups: number;
  truncated: boolean;
  sql: string;
  bytesProcessed: number | null;
  estimatedCostUsd: number | null;
  elapsedMs: number;
}

export interface EdaPreviewResult {
  columns: ColumnSchema[];
  rows: unknown[][];
  totalMatching: number | null;
  truncated: boolean;
  bytesProcessed: number | null;
  estimatedCostUsd: number | null;
  elapsedMs: number;
}

export type EdaActiveTab = "overview" | "group_by" | "preview";

export type EdaEjectSqlKind =
  | { kind: "filtered_data" }
  | { kind: "column_profile"; columnPath: string }
  | {
      kind: "anomaly_rows";
      columnPath: string;
      anomalyKind: QualityAlertKind;
    }
  | { kind: "group_by"; request: EdaGroupByRequest };
