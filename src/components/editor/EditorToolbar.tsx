import {
  AlertCircle,
  CheckCircle2,
  FileCode2,
  Link2,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  Save,
  SaveAll,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Star,
} from "lucide-react";
import { useMemo } from "react";
import { openSaveQueryFavouriteModal } from "../explorer/SaveQueryFavouriteModal";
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
import { useFilesStore } from "../../store/useFilesStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import {
  isTabDirty,
  resolveEffectiveMaxBytesBilled,
  useWorkspaceStore,
} from "../../store/useWorkspaceStore";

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
    toggleTabSessionMode,
    executeQuery,
    cancelQuery,
    triggerDryRun,
    saveTab,
    saveTabAs,
    reloadTabFromDisk,
  } = useWorkspaceStore();
  const { settings } = useSettingsStore();
  const { rootPath, refreshAllOpenDirs } = useFilesStore();

  const tab = tabs.find((t) => t.id === activeTabId);

  const stmtInfo = useMemo(() => {
    if (!tab) return { count: 0, active: null };
    const stmts = splitBigQueryStatements(tab.sql);
    const active = getStatementAtOffset(tab.sql, tab.cursorOffset);
    return { count: stmts.length, active };
  }, [tab]);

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

          {/* Save / Save As / Reload */}
          <button
            type="button"
            onClick={() => void handleSave()}
            title={
              tab.filePath
                ? `Save to ${tab.filePath} (Ctrl+S)`
                : "Save script to file (Ctrl+S)"
            }
            className={`flex h-7 items-center gap-1 rounded-md border px-2 text-xs transition ${
              dirty || !tab.filePath
                ? "border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20"
                : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-200"
            }`}
          >
            <Save className="h-3.5 w-3.5" />
            {(dirty || !tab.filePath) && (
              <span className="hidden sm:inline">{dirty ? "Save*" : "Save"}</span>
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleSaveAs()}
            title="Save As... (Ctrl+Shift+S)"
            className="flex h-7 w-7 items-center justify-center rounded-md border border-zinc-800 bg-zinc-900 text-zinc-400 transition hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <SaveAll className="h-3.5 w-3.5" />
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

          {tab.filePath && (
            <button
              type="button"
              onClick={() => void reloadTabFromDisk(tab.id)}
              title="Reload file content from disk"
              className="flex h-7 w-7 items-center justify-center rounded-md border border-zinc-800 bg-zinc-900 text-zinc-400 transition hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-200"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          )}

          <div className="h-4 w-px bg-zinc-800" />

          {/* Session Mode Toggle */}
          <button
            type="button"
            onClick={() => toggleTabSessionMode(tab.id)}
            disabled={tab.sessionLocked}
            title={
              tab.sessionLocked
                ? "Session is active; use End Session in the tab bar to terminate it"
                : "Toggle BigQuery Session Mode for this tab (persists temp tables across runs)"
            }
            className={`flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs transition ${
              tab.sessionId
                ? "border-violet-500/50 bg-violet-500/15 text-violet-200"
                : tab.sessionEnabled
                  ? "border-violet-500/40 bg-violet-500/10 text-violet-300"
                  : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
            } disabled:cursor-not-allowed`}
          >
            <Link2 className="h-3.5 w-3.5" />
            <span>
              {tab.sessionId
                ? "Session Active"
                : tab.sessionEnabled
                  ? "Session On"
                  : "Session Off"}
            </span>
          </button>

          {/* Location Selector */}
          <label
            title={
              tab.sessionLocked
                ? "Location is locked for the duration of this BigQuery session"
                : "Processing location for this tab"
            }
            className="flex items-center text-xs text-zinc-400"
          >
            <div className="relative flex items-center">
              <select
                value={tab.location}
                disabled={tab.sessionLocked}
                onChange={(e) => {
                  setTabLocation(tab.id, e.target.value);
                  void triggerDryRun(tab.id);
                }}
                className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-200 focus:border-sky-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
              >
                {LOCATIONS.map((loc) => (
                  <option key={loc} value={loc}>
                    {loc}
                  </option>
                ))}
              </select>
              {tab.sessionLocked && (
                <Lock className="ml-1 h-3 w-3 text-violet-400" />
              )}
            </div>
          </label>

          {/* maximumBytesBilled Guard Selector */}
          <label
            title="maximumBytesBilled safety guard for this tab"
            className="flex items-center gap-1 text-xs text-zinc-400"
          >
            <ShieldCheck
              className={`h-3.5 w-3.5 ${
                effectiveLimit !== null ? "text-emerald-400" : "text-zinc-500"
              }`}
            />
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
              className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-200 focus:border-sky-500 focus:outline-none"
            >
              {guardSelector.options.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          {/* Default Row Limit Selector */}
          <label
            title="Default row limit appended to queries without an explicit LIMIT"
            className="flex items-center text-xs text-zinc-400"
          >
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
              className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-200 focus:border-sky-500 focus:outline-none"
            >
              {rowLimitSelector.options.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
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
              onClick={() => void triggerDryRun(tab.id)}
              title={`${
                tab.dryRunError ??
                tab.dryRun?.diagnostics.map((d) => d.message).join("\n") ??
                "Dry run failed"
              }\n\nClick or press Ctrl+Shift+D to re-validate`}
              className="flex h-7 max-w-md items-center gap-1.5 truncate rounded-full border border-rose-500/30 bg-rose-500/10 px-2.5 text-rose-300 transition hover:bg-rose-500/20"
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                {tab.dryRunError ??
                  tab.dryRun?.diagnostics[0]?.message ??
                  "Syntax / validation error"}
              </span>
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
