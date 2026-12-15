import {
  AlertCircle,
  AtSign,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  FileCode2,
  Link2,
  Loader2,
  Lock,
  MoreHorizontal,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  SaveAll,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Star,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  collectDryRunErrorText,
  getUniqueRestrictedColumnNames,
  parseRestrictedColumnErrors,
} from "../../lib/bq-error-utils";
import {
  BQ_QUERY_PARAM_TYPES,
  defaultValueForParamType,
  findUnconfiguredQueryParams,
} from "../../lib/bq-query-params";
import { openSaveQueryFavouriteModal } from "../explorer/SaveQueryFavouriteModal";
import { openUploadDataModal } from "../upload/UploadDataModal";
import {
  getStatementAtOffset,
  splitBigQueryStatements,
} from "../../lib/bq-statement-splitter";
import { formatBytes, formatCostUsd } from "../../lib/format";
import { relativePathFrom } from "../../lib/path-utils";
import {
  buildGuardSelectorState,
  buildRowLimitSelectorState,
} from "../../lib/toolbar-options";
import { useAuthStore } from "../../store/useAuthStore";
import { useCopilotStore } from "../../store/useCopilotStore";
import { useFilesStore } from "../../store/useFilesStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useToastStore } from "../../store/useToastStore";
import {
  isTabDirty,
  resolveEffectiveMaxBytesBilled,
  useWorkspaceStore,
} from "../../store/useWorkspaceStore";
import { RestrictedColumnsCallout } from "./RestrictedColumnsCallout";

const LOCATIONS = [
  "US",
  "EU",
  "us-central1",
  "us-east1",
  "us-west1",
  "europe-west1",
  "europe-west2",
  "asia-northeast1",
];

export function EditorToolbar() {
  const {
    tabs,
    activeTabId,
    setTabLocation,
    setTabMaxBytesBilled,
    setTabRowLimit,
    setTabUseQueryCache,
    setTabQueryParameters,
    toggleTabSessionMode,
    executeQuery,
    cancelQuery,
    triggerDryRun,
    saveTab,
    saveTabAs,
    reloadTabFromDisk,
  } = useWorkspaceStore();
  const { profile } = useAuthStore();
  const { settings } = useSettingsStore();
  const { rootPath, refreshAllOpenDirs } = useFilesStore();
  const { showToast } = useToastStore();
  const { status: copilotStatus, askCopilotPreset } = useCopilotStore();
  const copilotReady =
    settings.copilotEnabled && copilotStatus?.authStatus === "OK";

  const [errorDetailsOpen, setErrorDetailsOpen] = useState(false);
  const [restrictedStripDismissed, setRestrictedStripDismissed] =
    useState(false);
  const [copiedDryRun, setCopiedDryRun] = useState(false);
  const [paramsOpen, setParamsOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const optionsRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!optionsOpen && !moreMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (optionsOpen && optionsRef.current && !optionsRef.current.contains(target)) {
        setOptionsOpen(false);
      }
      if (moreMenuOpen && moreMenuRef.current && !moreMenuRef.current.contains(target)) {
        setMoreMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOptionsOpen(false);
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [optionsOpen, moreMenuOpen]);

  const tab = tabs.find((t) => t.id === activeTabId);

  const unconfiguredParams = useMemo(() => {
    if (!tab) return [];
    return findUnconfiguredQueryParams(tab.sql, tab.queryParameters);
  }, [tab]);

  const stmtInfo = useMemo(() => {
    if (!tab) return { count: 0, active: null };
    const stmts = splitBigQueryStatements(tab.sql);
    const active = getStatementAtOffset(tab.sql, tab.cursorOffset);
    return { count: stmts.length, active };
  }, [tab]);

  const dryRunErrorText = useMemo(() => {
    if (!tab || tab.dryRunStatus !== "error") return null;
    return collectDryRunErrorText(tab.dryRunError, tab.dryRun);
  }, [tab]);

  const restrictedIssues = useMemo(
    () => (dryRunErrorText ? parseRestrictedColumnErrors(dryRunErrorText) : []),
    [dryRunErrorText]
  );

  const restrictedColCount = useMemo(
    () => getUniqueRestrictedColumnNames(restrictedIssues).length,
    [restrictedIssues]
  );

  useEffect(() => {
    setErrorDetailsOpen(false);
    setRestrictedStripDismissed(false);
    setCopiedDryRun(false);
  }, [tab?.id, dryRunErrorText]);

  useEffect(() => {
    if (!copiedDryRun) return;
    const timer = window.setTimeout(() => setCopiedDryRun(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copiedDryRun]);

  if (!tab) return null;

  const hasSelection = tab.selectionSql.trim().length > 0;
  const runLabel = hasSelection
    ? "Run Selection"
    : stmtInfo.count > 1
      ? "Run Statement"
      : "Run";
  const runTooltip = hasSelection
    ? "Run highlighted selection (Ctrl+Enter)"
    : stmtInfo.active && stmtInfo.count > 1
      ? `Run statement under cursor (lines ${stmtInfo.active.startLine}-${stmtInfo.active.endLine}) · Ctrl+Enter`
      : "Run query (Ctrl+Enter)";

  const guardSelector = buildGuardSelectorState(
    tab.maxBytesBilled,
    settings.defaultMaxBytesBilled
  );

  const rowLimitSelector = buildRowLimitSelectorState(
    tab.rowLimit,
    settings.defaultRowLimit
  );

  const effectiveLimit = resolveEffectiveMaxBytesBilled(
    tab.maxBytesBilled,
    settings.defaultMaxBytesBilled
  );

  const exceedsGuard =
    effectiveLimit !== null &&
    tab.dryRun?.valid === true &&
    tab.dryRun.totalBytesProcessed !== null &&
    tab.dryRun.totalBytesProcessed > effectiveLimit;

  const dirty = isTabDirty(tab);
  const defaultLocation = profile?.defaultLocation?.trim() || "US";
  const locationOverridden = tab.location !== defaultLocation;
  const rowLimitOverridden = tab.rowLimit !== null;
  const guardOverridden = tab.maxBytesBilled !== null;
  const cacheDisabled = !tab.useQueryCache;

  const overrideChips: { key: string; label: string; amber?: boolean }[] = [];
  if (locationOverridden) {
    overrideChips.push({ key: "loc", label: tab.location });
  }
  if (cacheDisabled) {
    overrideChips.push({ key: "cache", label: "No Cache", amber: true });
  }
  if (rowLimitOverridden) {
    overrideChips.push({
      key: "limit",
      label:
        tab.rowLimit! < 0
          ? "No Limit"
          : `${tab.rowLimit!.toLocaleString()} rows`,
    });
  }
  if (guardOverridden) {
    overrideChips.push({
      key: "guard",
      label:
        tab.maxBytesBilled! < 0
          ? "Guard Off"
          : `Guard ${formatBytes(tab.maxBytesBilled!)}`,
      amber: tab.maxBytesBilled! < 0,
    });
  }
  const hasAnyOverrides = overrideChips.length > 0;

  const handleSave = async () => {
    const savedPath = await saveTab(tab.id, rootPath);
    if (savedPath && rootPath) {
      void refreshAllOpenDirs();
    }
  };

  const handleSaveAs = async () => {
    const savedPath = await saveTabAs(tab.id, rootPath);
    if (savedPath && rootPath) {
      void refreshAllOpenDirs();
    }
  };

  return (
    <div className="border-b border-zinc-800 bg-zinc-900/50">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void executeQuery(tab.id, "current")}
            disabled={tab.running}
            title={runTooltip}
            className="flex h-7 items-center gap-1.5 rounded-md bg-sky-600 px-3 text-xs font-medium text-white shadow-xs transition hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {tab.running ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5 fill-current" />
            )}
            <span>{runLabel}</span>
          </button>

          {stmtInfo.count > 1 && !hasSelection && !tab.running && (
            <button
              type="button"
              onClick={() => void executeQuery(tab.id, "all")}
              title="Run entire script (Ctrl+Shift+Enter)"
              className="flex h-7 items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 text-xs text-zinc-300 transition hover:border-zinc-600 hover:bg-zinc-800"
            >
              <span>Run All ({stmtInfo.count})</span>
            </button>
          )}

          {tab.running && (
            <button
              type="button"
              onClick={() => void cancelQuery(tab.id)}
              disabled={tab.cancelling}
              className="flex h-7 items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-500/15 px-2.5 text-xs font-medium text-rose-300 transition hover:bg-rose-500/25 disabled:opacity-50"
            >
              <Square className="h-3 w-3 fill-current" />
              <span>{tab.cancelling ? "Cancelling..." : "Cancel"}</span>
            </button>
          )}

          <div className="h-4 w-px bg-zinc-800" />

          {/* Compact File & Favourites Actions */}
          <button
            type="button"
            onClick={() => void handleSave()}
            title={
              tab.filePath
                ? `Save to ${tab.filePath} (Ctrl+S)`
                : "Save script to file (Ctrl+S)"
            }
            className={`relative flex h-7 w-7 items-center justify-center rounded-md border transition ${
              dirty || !tab.filePath
                ? "border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20"
                : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-200"
            }`}
          >
            <Save className="h-3.5 w-3.5" />
            {dirty && (
              <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-amber-400 ring-1 ring-zinc-950" />
            )}
          </button>

          <button
            type="button"
            disabled={!tab.sql.trim()}
            onClick={() =>
              openSaveQueryFavouriteModal(
                hasSelection ? tab.selectionSql : tab.sql,
                tab.title
              )
            }
            title={
              hasSelection
                ? "Save selected SQL to Favourites"
                : "Save query to Favourites"
            }
            className="flex h-7 w-7 items-center justify-center rounded-md border border-zinc-800 bg-zinc-900 text-zinc-400 transition hover:border-amber-500/40 hover:bg-zinc-800 hover:text-amber-300 disabled:opacity-40"
          >
            <Star className="h-3.5 w-3.5" />
          </button>

          <div ref={moreMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setMoreMenuOpen((v) => !v)}
              title="More file actions"
              aria-label="More file actions"
              className={`flex h-7 w-7 items-center justify-center rounded-md border transition ${
                moreMenuOpen
                  ? "border-zinc-700 bg-zinc-800 text-zinc-100"
                  : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-200"
              }`}
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>

            {moreMenuOpen && (
              <div className="absolute top-full left-0 z-40 mt-1 w-48 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950 py-1 text-xs shadow-xl">
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    void handleSaveAs();
                  }}
                  className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-zinc-200 hover:bg-zinc-900"
                >
                  <span className="flex items-center gap-2">
                    <SaveAll className="h-3.5 w-3.5 text-zinc-400" />
                    <span>Save As...</span>
                  </span>
                  <span className="text-[10px] text-zinc-500">Ctrl+Shift+S</span>
                </button>
                {tab.filePath && (
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      void reloadTabFromDisk(tab.id);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-zinc-200 hover:bg-zinc-900"
                  >
                    <RefreshCw className="h-3.5 w-3.5 text-zinc-400" />
                    <span>Reload from Disk</span>
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="h-4 w-px bg-zinc-800" />

          {/* Compact Session Mode Toggle */}
          <button
            type="button"
            onClick={() => toggleTabSessionMode(tab.id)}
            disabled={tab.sessionLocked}
            title={
              tab.sessionLocked
                ? "Session is active across tabs; use End Session in the tab bar to terminate it"
                : tab.sessionEnabled
                  ? "Session Mode armed (first query creates a session across tabs)"
                  : "Toggle BigQuery Session Mode across tabs (persists temp tables across runs and tabs)"
            }
            className={`flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs transition ${
              tab.sessionId
                ? "border-violet-500/50 bg-violet-500/15 text-violet-200"
                : tab.sessionEnabled
                  ? "border-violet-500/40 bg-violet-500/10 text-violet-300"
                  : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
            } disabled:cursor-not-allowed`}
          >
            <Link2 className="h-3.5 w-3.5" />
            <span>Session</span>
            {tab.sessionId && (
              <span className="h-1.5 w-1.5 rounded-full bg-violet-400" />
            )}
            {tab.sessionLocked && (
              <Lock className="h-3 w-3 text-violet-400" />
            )}
          </button>

          {/* Compact Named Query Parameters Toggle (@param) */}
          <button
            type="button"
            onClick={() => setParamsOpen((v) => !v)}
            title="Configure BigQuery named query parameters (@param)"
            className={`flex h-7 items-center gap-1 rounded-md border px-2 text-xs transition ${
              paramsOpen || tab.queryParameters.length > 0
                ? "border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20"
                : unconfiguredParams.length > 0
                  ? "border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
                  : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
            }`}
          >
            <AtSign className="h-3.5 w-3.5" />
            {(paramsOpen ||
              tab.queryParameters.length > 0 ||
              unconfiguredParams.length > 0) && <span>Params</span>}
            {(tab.queryParameters.length > 0 ||
              unconfiguredParams.length > 0) && (
              <span
                className={`rounded px-1 py-0.2 text-[10px] font-medium ${
                  unconfiguredParams.length > 0
                    ? "bg-amber-500/20 text-amber-300"
                    : "bg-sky-500/20 text-sky-200"
                }`}
              >
                {tab.queryParameters.length}
                {unconfiguredParams.length > 0
                  ? ` +${unconfiguredParams.length}`
                  : ""}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() =>
              openUploadDataModal({
                destinationKind:
                  tab.sessionEnabled || tab.sessionId
                    ? "session_temp"
                    : "permanent",
              })
            }
            title="Upload CSV, Excel, or Parquet to BigQuery"
            className="flex h-7 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 text-xs text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <Upload className="h-3.5 w-3.5 text-sky-400" />
            <span className="hidden sm:inline">Upload</span>
          </button>

          {/* Consolidated Tab Execution Options Popover (Location, Row Limit, Guard, Cache) */}
          <div ref={optionsRef} className="relative flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setOptionsOpen((v) => !v)}
              title="Tab execution options: location, row limit, bytes billed guard, and query cache"
              className={`flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs transition ${
                optionsOpen || hasAnyOverrides
                  ? "border-sky-500/40 bg-sky-500/10 text-sky-200 hover:bg-sky-500/20"
                  : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-200"
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Options</span>
              {overrideChips.map((chip) => (
                <span
                  key={chip.key}
                  className={`rounded px-1.5 py-0.2 text-[10px] font-medium ${
                    chip.amber
                      ? "bg-amber-500/20 text-amber-300"
                      : "bg-zinc-800 text-zinc-200"
                  }`}
                >
                  {chip.label}
                </span>
              ))}
              <ChevronDown className="h-3 w-3 opacity-70" />
            </button>

            {optionsOpen && (
              <div className="absolute top-full left-0 z-40 mt-1.5 w-72 space-y-3 rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs shadow-2xl">
                <div className="flex items-center justify-between border-b border-zinc-800 pb-2">
                  <span className="font-semibold text-zinc-100">
                    Tab Execution Options
                  </span>
                  <button
                    type="button"
                    onClick={() => setOptionsOpen(false)}
                    className="rounded p-0.5 text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* Location */}
                <div>
                  <label className="mb-1 flex items-center justify-between text-[11px] font-medium text-zinc-300">
                    <span>Processing Location</span>
                    {tab.sessionLocked && (
                      <span className="inline-flex items-center gap-1 text-[10px] text-violet-300">
                        <Lock className="h-2.5 w-2.5" />
                        Session locked
                      </span>
                    )}
                  </label>
                  <select
                    value={tab.location}
                    disabled={tab.sessionLocked}
                    onChange={(e) => {
                      setTabLocation(tab.id, e.target.value);
                      void triggerDryRun(tab.id);
                    }}
                    className="w-full rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {LOCATIONS.map((loc) => (
                      <option key={loc} value={loc}>
                        {loc}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Row Limit */}
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-zinc-300">
                    Default Row Limit
                  </label>
                  <select
                    value={rowLimitSelector.selectedValue}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (v === "default") {
                        setTabRowLimit(tab.id, null);
                      } else {
                        setTabRowLimit(tab.id, Number.parseInt(v, 10));
                      }
                    }}
                    className="w-full rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
                  >
                    {rowLimitSelector.options.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* maximumBytesBilled Guard */}
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-zinc-300">
                    Bytes Billed Guard
                  </label>
                  <select
                    value={guardSelector.selectedValue}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (v === "default") {
                        setTabMaxBytesBilled(tab.id, null);
                      } else {
                        setTabMaxBytesBilled(tab.id, Number.parseInt(v, 10));
                      }
                    }}
                    className="w-full rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
                  >
                    {guardSelector.options.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-[10px] text-zinc-500">
                    Global default configured in Settings → Query Execution.
                  </p>
                </div>

                {/* Query Cache Toggle */}
                <div className="flex items-center justify-between gap-2 rounded-md border border-zinc-800 bg-zinc-900/50 px-2.5 py-2">
                  <div>
                    <div className="text-[11px] font-medium text-zinc-200">
                      BigQuery Result Cache
                    </div>
                    <div className="text-[10px] text-zinc-500">
                      Disable to benchmark uncached runtime.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setTabUseQueryCache(tab.id, !tab.useQueryCache)
                    }
                    className={`flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition ${
                      tab.useQueryCache
                        ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                        : "border-amber-500/45 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
                    }`}
                  >
                    <Zap className="h-3 w-3" />
                    <span>{tab.useQueryCache ? "On" : "Off"}</span>
                  </button>
                </div>

                {hasAnyOverrides && (
                  <button
                    type="button"
                    onClick={() => {
                      setTabMaxBytesBilled(tab.id, null);
                      setTabRowLimit(tab.id, null);
                      setTabUseQueryCache(tab.id, true);
                      if (!tab.sessionLocked && tab.location !== defaultLocation) {
                        setTabLocation(tab.id, defaultLocation);
                        void triggerDryRun(tab.id);
                      }
                    }}
                    className="w-full rounded border border-zinc-800 bg-zinc-900 py-1.5 text-[11px] font-medium text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
                  >
                    Reset Tab Overrides
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Clickable Live Dry Run Cost & Diagnostic Badge */}
        <div className="flex items-center gap-2 text-xs">
          {tab.dryRunStatus === "validating" ? (
            <span className="flex h-7 items-center gap-1.5 rounded-full border border-zinc-700 bg-zinc-900 px-2.5 text-zinc-400">
              <Loader2 className="h-3 w-3 animate-spin" />
              Estimating...
            </span>
          ) : tab.dryRunStatus === "valid" && tab.dryRun ? (
            <button
              type="button"
              onClick={() => void triggerDryRun(tab.id)}
              title={[
                "Dry run estimate · Click or press Ctrl+Shift+D to refresh",
                tab.dryRun.referencedTables.length > 0
                  ? `Tables: ${tab.dryRun.referencedTables.join(", ")}`
                  : null,
              ]
                .filter(Boolean)
                .join("\n")}
              className={`flex h-7 items-center gap-1.5 rounded-full border px-2.5 transition ${
                exceedsGuard
                  ? "border-amber-500/45 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
                  : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
              }`}
            >
              {exceedsGuard ? (
                <ShieldAlert className="h-3.5 w-3.5 text-amber-400" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" />
              )}
              <span>
                {exceedsGuard
                  ? `Exceeds ${formatBytes(effectiveLimit)} · `
                  : ""}
                <strong className="font-semibold">
                  {formatBytes(tab.dryRun.totalBytesProcessed)}
                </strong>{" "}
                · {formatCostUsd(tab.dryRun.estimatedCostUsd)}
              </span>
            </button>
          ) : tab.dryRunStatus === "error" ? (
            <button
              type="button"
              onClick={() => {
                if (restrictedIssues.length > 0 && restrictedStripDismissed) {
                  setRestrictedStripDismissed(false);
                } else {
                  setErrorDetailsOpen((v) => !v);
                }
              }}
              title={`${
                dryRunErrorText ?? "Dry run failed"
              }\n\nClick to expand or collapse error details`}
              className={`flex h-7 max-w-md items-center gap-1.5 rounded-full border px-2.5 transition ${
                restrictedIssues.length > 0
                  ? "border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
                  : "border-rose-500/35 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20"
              }`}
            >
              {restrictedIssues.length > 0 ? (
                <Lock className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              ) : (
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">
                {restrictedIssues.length > 0
                  ? `${restrictedColCount} restricted column${restrictedColCount === 1 ? "" : "s"}`
                  : dryRunErrorText ?? "Syntax / validation error"}
              </span>
              {(
                restrictedIssues.length > 0
                  ? !restrictedStripDismissed
                  : errorDetailsOpen
              ) ? (
                <ChevronUp className="h-3 w-3 shrink-0 opacity-75" />
              ) : (
                <ChevronDown className="h-3 w-3 shrink-0 opacity-75" />
              )}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void triggerDryRun(tab.id)}
              title="Run dry-run estimate & validation (Ctrl+Shift+D)"
              className="flex h-7 items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900 px-2.5 text-zinc-400 transition hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-200"
            >
              <Sparkles className="h-3.5 w-3.5 text-amber-400" />
              <span>Dry Run</span>
            </button>
          )}
        </div>
      </div>

      {paramsOpen && (
        <div className="space-y-2 border-t border-zinc-800 bg-zinc-950/80 px-3 py-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-zinc-200">
                Named Query Parameters
              </span>
              <span className="text-[11px] text-zinc-500">
                Use <code>@name</code> in SQL. For <code>ARRAY&lt;T&gt;</code>, separate values with commas or pass a JSON array.
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  setTabQueryParameters(tab.id, [
                    ...tab.queryParameters,
                    { name: "", paramType: "STRING", value: "" },
                  ])
                }
                className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-zinc-200 hover:bg-zinc-800"
              >
                <Plus className="h-3 w-3 text-sky-400" />
                Add Parameter
              </button>
              <button
                type="button"
                disabled={tab.dryRunStatus === "validating"}
                onClick={() => void triggerDryRun(tab.id)}
                className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
              >
                <RotateCw
                  className={`h-3 w-3 ${tab.dryRunStatus === "validating" ? "animate-spin" : ""}`}
                />
                <span>
                  {tab.dryRunStatus === "validating"
                    ? "Validating..."
                    : "Apply & Re-validate"}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setParamsOpen(false)}
                title="Close parameters panel"
                className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {unconfiguredParams.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-amber-300">
                Detected in SQL:
              </span>
              {unconfiguredParams.map((paramName) => (
                <button
                  key={paramName}
                  type="button"
                  onClick={() =>
                    setTabQueryParameters(tab.id, [
                      ...tab.queryParameters,
                      {
                        name: paramName,
                        paramType: "STRING",
                        value: defaultValueForParamType("STRING"),
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 font-mono-code text-[11px] text-amber-200 hover:bg-amber-500/20"
                >
                  <Plus className="h-2.5 w-2.5" />@{paramName}
                </button>
              ))}
            </div>
          )}

          {tab.queryParameters.length === 0 ? (
            <div className="text-[11px] text-zinc-500">
              No query parameters configured on this tab.
            </div>
          ) : (
            <div className="space-y-1.5">
              {tab.queryParameters.map((param, idx) => (
                <div
                  key={idx}
                  className="flex flex-wrap items-center gap-2 sm:flex-nowrap"
                >
                  <div className="relative w-40 shrink-0">
                    <span className="pointer-events-none absolute top-1.5 left-2 font-mono-code text-xs text-zinc-500">
                      @
                    </span>
                    <input
                      type="text"
                      value={param.name}
                      onChange={(e) => {
                        const next = tab.queryParameters.map((item, i) =>
                          i === idx ? { ...item, name: e.target.value } : item
                        );
                        setTabQueryParameters(tab.id, next);
                      }}
                      placeholder="param_name"
                      className="w-full rounded border border-zinc-800 bg-zinc-900 py-1 pr-2 pl-6 font-mono-code text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
                    />
                  </div>

                  <select
                    value={param.paramType}
                    onChange={(e) => {
                      const nextType = e.target.value;
                      const next = tab.queryParameters.map((item, i) =>
                        i === idx
                          ? {
                              ...item,
                              paramType: nextType,
                              value:
                                item.value === ""
                                  ? defaultValueForParamType(nextType)
                                  : item.value,
                            }
                          : item
                      );
                      setTabQueryParameters(tab.id, next);
                    }}
                    className="w-36 shrink-0 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono-code text-xs text-zinc-200 focus:border-sky-500 focus:outline-none"
                  >
                    {BQ_QUERY_PARAM_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>

                  {param.paramType.toUpperCase() === "BOOL" ? (
                    <select
                      value={
                        param.value.toLowerCase() === "false" ? "false" : "true"
                      }
                      onChange={(e) => {
                        const next = tab.queryParameters.map((item, i) =>
                          i === idx ? { ...item, value: e.target.value } : item
                        );
                        setTabQueryParameters(tab.id, next);
                      }}
                      className="min-w-0 flex-1 rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1 font-mono-code text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
                    >
                      <option value="true">true</option>
                      <option value="false">false</option>
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={param.value}
                      onChange={(e) => {
                        const next = tab.queryParameters.map((item, i) =>
                          i === idx ? { ...item, value: e.target.value } : item
                        );
                        setTabQueryParameters(tab.id, next);
                      }}
                      placeholder={
                        param.paramType.startsWith("ARRAY<")
                          ? "value1, value2"
                          : param.paramType === "DATE"
                            ? "YYYY-MM-DD"
                            : "Parameter value"
                      }
                      className="min-w-0 flex-1 rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1 font-mono-code text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
                    />
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      setTabQueryParameters(
                        tab.id,
                        tab.queryParameters.filter((_, i) => i !== idx)
                      )
                    }
                    title="Remove parameter"
                    className="rounded p-1 text-zinc-500 hover:bg-zinc-900 hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab.dryRunStatus === "error" &&
        dryRunErrorText &&
        (errorDetailsOpen ||
          (restrictedIssues.length > 0 && !restrictedStripDismissed)) && (
          <div className="border-t border-rose-500/25 bg-rose-950/20 px-3 py-2 text-xs">
            {restrictedIssues.length > 0 ? (
              <div className="space-y-2">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <RestrictedColumnsCallout
                      issues={restrictedIssues}
                      compact
                      onJumpToColumn={(columnName, policyTag) =>
                        window.dispatchEvent(
                          new CustomEvent("betterquery:reveal-column", {
                            detail: { columnName, policyTag },
                          })
                        )
                      }
                      onCopyFullError={async () => {
                        await navigator.clipboard.writeText(dryRunErrorText);
                        setCopiedDryRun(true);
                        showToast("Copied dry-run error", "success");
                      }}
                      fullErrorCopied={copiedDryRun}
                    />
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setRestrictedStripDismissed(true);
                        setErrorDetailsOpen(false);
                      }}
                      title="Collapse restricted columns panel"
                      className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                    {copilotReady && (
                      <button
                        type="button"
                        onClick={() =>
                          void askCopilotPreset(
                            tab.id,
                            "Rewrite this BigQuery query to avoid accessing the restricted policy-tag columns (using EXCEPT(...) or explicit non-restricted columns from the table schema).",
                            {
                              overrideError: dryRunErrorText,
                              forceIncludeError: true,
                            }
                          )
                        }
                        title="Ask GitHub Copilot to rewrite around restricted columns"
                        className="flex items-center gap-1 rounded border border-sky-500/35 bg-sky-500/15 px-1.5 py-0.5 text-[11px] text-sky-200 hover:bg-sky-500/25"
                      >
                        <Sparkles className="h-3 w-3 text-sky-400" />
                        <span>Ask Copilot</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void triggerDryRun(tab.id)}
                      title="Re-run dry-run validation (Ctrl+Shift+D)"
                      className="flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-[11px] text-zinc-200 hover:bg-zinc-800"
                    >
                      <RotateCw className="h-3 w-3" />
                      <span>Re-validate</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setErrorDetailsOpen((v) => !v)}
                      className="rounded px-1.5 py-0.5 text-[11px] text-rose-300/80 hover:bg-rose-500/15 hover:text-rose-200"
                    >
                      {errorDetailsOpen ? "Hide raw" : "Show raw"}
                    </button>
                  </div>
                </div>

                {errorDetailsOpen && (
                  <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded border border-rose-500/20 bg-zinc-950/70 p-2 font-mono-code text-[11px] leading-relaxed text-rose-200 select-text">
                    {dryRunErrorText}
                  </pre>
                )}
              </div>
            ) : (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-medium text-rose-300">
                    <AlertCircle className="h-3.5 w-3.5 text-rose-400" />
                    <span>Dry Run Error</span>
                    {tab.dryRun && tab.dryRun.diagnostics.length > 1 && (
                      <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-normal text-rose-200">
                        {tab.dryRun.diagnostics.length} issues
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    {copilotReady && (
                      <button
                        type="button"
                        onClick={() =>
                          void askCopilotPreset(
                            tab.id,
                            "Diagnose and fix the BigQuery dry-run error in this query.",
                            {
                              overrideError: dryRunErrorText,
                              forceIncludeError: true,
                            }
                          )
                        }
                        title="Ask GitHub Copilot to fix this error"
                        className="flex items-center gap-1 rounded border border-sky-500/35 bg-sky-500/15 px-2 py-0.5 text-[11px] text-sky-200 hover:bg-sky-500/25"
                      >
                        <Sparkles className="h-3 w-3 text-sky-400" />
                        <span>Ask Copilot</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        await navigator.clipboard.writeText(dryRunErrorText);
                        setCopiedDryRun(true);
                        showToast("Copied dry-run error", "success");
                      }}
                      className="flex items-center gap-1 rounded border border-rose-500/30 bg-zinc-950/60 px-2 py-0.5 text-[11px] text-rose-200 hover:bg-rose-500/20"
                    >
                      {copiedDryRun ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>{copiedDryRun ? "Copied" : "Copy Error"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void triggerDryRun(tab.id)}
                      className="flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-200 hover:bg-zinc-800"
                    >
                      <RotateCw className="h-3 w-3" />
                      <span>Re-validate</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setErrorDetailsOpen(false)}
                      title="Close error details"
                      className="rounded p-0.5 text-rose-300/70 hover:bg-rose-500/20 hover:text-rose-100"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {tab.dryRun && tab.dryRun.diagnostics.length > 0 ? (
                  <div className="max-h-40 space-y-1 overflow-y-auto rounded border border-rose-500/20 bg-zinc-950/70 p-2">
                    {tab.dryRun.diagnostics.map((diag, idx) => (
                      <div
                        key={`${idx}-${diag.line ?? 0}-${diag.column ?? 0}`}
                        className="flex items-start gap-2 font-mono-code text-[11px] leading-relaxed text-rose-200 select-text"
                      >
                        {diag.line !== null && diag.column !== null && (
                          <button
                            type="button"
                            onClick={() =>
                              window.dispatchEvent(
                                new CustomEvent("betterquery:reveal-position", {
                                  detail: {
                                    line: diag.line,
                                    column: diag.column,
                                  },
                                })
                              )
                            }
                            title={`Jump to line ${diag.line}, column ${diag.column}`}
                            className="mt-0.5 shrink-0 rounded border border-rose-500/35 bg-rose-500/15 px-1.5 py-0 text-[10px] text-rose-200 hover:bg-rose-500/30"
                          >
                            {diag.line}:{diag.column}
                          </button>
                        )}
                        <span className="min-w-0 whitespace-pre-wrap">
                          {diag.message}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded border border-rose-500/20 bg-zinc-950/70 p-2 font-mono-code text-[11px] leading-relaxed text-rose-200 select-text">
                    {dryRunErrorText}
                  </pre>
                )}
              </div>
            )}
          </div>
        )}

      {tab.filePath && (
        <div className="flex items-center gap-1.5 border-t border-zinc-800/70 bg-zinc-950/60 px-3 py-1 font-mono-code text-[11px] text-zinc-400">
          <FileCode2 className="h-3 w-3 shrink-0 text-sky-400" />
          <span className="truncate" title={tab.filePath}>
            {relativePathFrom(tab.filePath, rootPath)}
          </span>
          {dirty && <span className="text-amber-400">(unsaved)</span>}
        </div>
      )}
    </div>
  );
}
