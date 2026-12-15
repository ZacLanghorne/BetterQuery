import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AlertTriangle,
  BarChart3,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileJson,
  FilePlus2,
  FileSpreadsheet,
  History,
  Loader2,
  Lock,
  Pencil,
  RotateCcw,
  Sparkles,
  Square,
  Star,
  Table2,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { parseRestrictedColumnErrors } from "../../lib/bq-error-utils";
import { formatBytes, formatCostUsd, formatDurationMs } from "../../lib/format";
import { exportLoadedResult, type ExportFormat } from "../../lib/result-export";
import { normalizeIpcError } from "../../lib/tauri-api";
import { useCopilotStore } from "../../store/useCopilotStore";
import { useEdaStore } from "../../store/useEdaStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useToastStore } from "../../store/useToastStore";
import {
  type ResultTabEntry,
  useWorkspaceStore,
} from "../../store/useWorkspaceStore";
import { RestrictedColumnsCallout } from "../editor/RestrictedColumnsCallout";
import { ContextMenu, type ContextMenuState } from "../ui/ContextMenu";
import { openSaveQueryFavouriteModal } from "../explorer/SaveQueryFavouriteModal";
import { ExportMenu } from "./ExportMenu";
import { QueryHistoryTab } from "./QueryHistoryTab";
import { type GridStatusInfo, VirtualDataGrid } from "./VirtualDataGrid";

export function ResultsPanel() {
  const {
    tabs,
    activeTabId,
    resultTabs,
    activeResultTabId,
    resultsPanelView,
    selectResultTab,
    renameResultTab,
    closeResultTab,
    closeOtherResultTabs,
    closeAllResultTabs,
    setResultsPanelView,
    createTab,
    resetExpiredSession,
    setTabRunError,
    executeQuery,
    cancelQuery,
  } = useWorkspaceStore();
  const { showToast } = useToastStore();
  const { settings } = useSettingsStore();
  const { status: copilotStatus, askCopilotPreset } = useCopilotStore();
  const copilotReady =
    settings.copilotEnabled && copilotStatus?.authStatus === "OK";

  const [copiedJobId, setCopiedJobId] = useState(false);
  const [copiedRunError, setCopiedRunError] = useState(false);
  const [showRawRunError, setShowRawRunError] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [gridStatus, setGridStatus] = useState<GridStatusInfo | null>(null);
  const [editingResultTabId, setEditingResultTabId] = useState<string | null>(
    null
  );
  const [draftResultTabLabel, setDraftResultTabLabel] = useState("");
  const committingRenameRef = useRef(false);
  const cancelledRenameRef = useRef(false);
  const copyMarkdownRef = useRef<(() => Promise<void>) | null>(null);
  const [runElapsedMs, setRunElapsedMs] = useState(0);

  const editorTab = tabs.find((t) => t.id === activeTabId);
  const activeResultTab =
    resultTabs.find((r) => r.id === activeResultTabId) ?? null;
  const result = activeResultTab?.result ?? null;
  const runError = editorTab?.runError ?? null;
  const running = editorTab?.running ?? false;
  const cancelling = editorTab?.cancelling ?? false;

  const runRestrictedIssues = useMemo(
    () => parseRestrictedColumnErrors(runError),
    [runError]
  );

  useEffect(() => {
    setGridStatus(null);
  }, [result?.resultId]);

  useEffect(() => {
    setCopiedRunError(false);
    setShowRawRunError(false);
  }, [runError]);

  useEffect(() => {
    if (!copiedRunError) return;
    const timer = window.setTimeout(() => setCopiedRunError(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copiedRunError]);

  useEffect(() => {
    if (
      editingResultTabId &&
      !resultTabs.some((r) => r.id === editingResultTabId)
    ) {
      setEditingResultTabId(null);
    }
  }, [editingResultTabId, resultTabs]);

  useEffect(() => {
    if (!running) {
      setRunElapsedMs(0);
      return;
    }
    const startedAt = Date.now();
    setRunElapsedMs(0);
    const interval = window.setInterval(() => {
      setRunElapsedMs(Date.now() - startedAt);
    }, 100);
    return () => window.clearInterval(interval);
  }, [running, editorTab?.id]);

  const startRenameResultTab = (entry: ResultTabEntry) => {
    committingRenameRef.current = false;
    cancelledRenameRef.current = false;
    setEditingResultTabId(entry.id);
    setDraftResultTabLabel(entry.label);
  };

  const cancelRenameResultTab = () => {
    cancelledRenameRef.current = true;
    setEditingResultTabId(null);
    setDraftResultTabLabel("");
  };

  const commitRenameResultTab = () => {
    if (committingRenameRef.current || cancelledRenameRef.current) return;
    if (!editingResultTabId) return;
    committingRenameRef.current = true;
    try {
      renameResultTab(editingResultTabId, draftResultTabLabel);
    } finally {
      setEditingResultTabId(null);
      setDraftResultTabLabel("");
      committingRenameRef.current = false;
    }
  };

  const handleCopyJobId = async (jobId: string) => {
    await navigator.clipboard.writeText(jobId);
    setCopiedJobId(true);
    window.setTimeout(() => setCopiedJobId(false), 1500);
  };

  const handleOpenConsole = async (url: string) => {
    try {
      await openUrl(url);
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  const handleExportEntry = async (
    entry: ResultTabEntry,
    format: ExportFormat
  ) => {
    try {
      const outcome = await exportLoadedResult(
        entry.result.resultId,
        entry.result.jobId,
        format
      );
      if (outcome) {
        showToast(
          `Exported ${outcome.count.toLocaleString()} rows to ${format.toUpperCase()}`,
          "success"
        );
      }
    } catch (err) {
      showToast(normalizeIpcError(err).message, "error", 4000);
    }
  };

  const openResultTabMenu = (e: React.MouseEvent, entry: ResultTabEntry) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { kind: "header", id: "hdr-res-tab", label: entry.label },
        {
          kind: "action",
          id: "res-rename",
          label: "Rename Result Tab",
          icon: <Pencil className="h-3.5 w-3.5 text-zinc-400" />,
          onSelect: () => startRenameResultTab(entry),
        },
        {
          kind: "action",
          id: "res-eda",
          label: "Explore Results (EDA)",
          icon: <BarChart3 className="h-3.5 w-3.5 text-sky-400" />,
          disabled: entry.result.schema.length === 0,
          onSelect: () => {
            void useEdaStore.getState().openForResult({
              resultId: entry.result.resultId,
              sql: entry.sql || entry.result.querySql || null,
              location: entry.result.location,
              sessionId: entry.result.sessionId,
              label: entry.label,
              appliedRowLimit: entry.result.appliedRowLimit,
            });
          },
        },
        ...(entry.sql.trim()
          ? [
              {
                kind: "action" as const,
                id: "res-open-sql",
                label: "Open Query in New Tab",
                icon: <FilePlus2 className="h-3.5 w-3.5 text-sky-400" />,
                onSelect: () => createTab(entry.sql, entry.label),
              },
              {
                kind: "action" as const,
                id: "res-copy-sql",
                label: "Copy Query",
                icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
                onSelect: async () => {
                  await navigator.clipboard.writeText(entry.sql);
                  showToast("Copied query", "success");
                },
              },
              {
                kind: "action" as const,
                id: "res-save-fav",
                label: "Save Query to Favourites...",
                icon: <Star className="h-3.5 w-3.5 text-amber-400" />,
                onSelect: () =>
                  openSaveQueryFavouriteModal(entry.sql, entry.label),
              },
            ]
          : []),
        {
          kind: "action",
          id: "res-copy-job",
          label: "Copy Job ID",
          icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
          onSelect: async () => {
            await navigator.clipboard.writeText(entry.result.jobId);
            showToast("Copied Job ID", "success");
          },
        },
        {
          kind: "action",
          id: "res-export",
          label: "Export Results",
          icon: <Download className="h-3.5 w-3.5 text-emerald-400" />,
          children: [
            {
              kind: "action",
              id: "res-exp-csv",
              label: "Export to CSV...",
              icon: <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-400" />,
              onSelect: () => handleExportEntry(entry, "csv"),
            },
            {
              kind: "action",
              id: "res-exp-json",
              label: "Export to JSON...",
              icon: <FileJson className="h-3.5 w-3.5 text-amber-400" />,
              onSelect: () => handleExportEntry(entry, "json"),
            },
            {
              kind: "action",
              id: "res-exp-ndjson",
              label: "Export to NDJSON...",
              icon: <Download className="h-3.5 w-3.5 text-sky-400" />,
              onSelect: () => handleExportEntry(entry, "ndjson"),
            },
          ],
        },
        { kind: "separator", id: "sep-res-close" },
        {
          kind: "action",
          id: "res-close-one",
          label: "Close Result",
          onSelect: () => closeResultTab(entry.id),
        },
        {
          kind: "action",
          id: "res-close-others",
          label: "Close Other Results",
          disabled: resultTabs.length <= 1,
          onSelect: () => closeOtherResultTabs(entry.id),
        },
        {
          kind: "action",
          id: "res-close-all",
          label: "Close All Results",
          danger: true,
          onSelect: () => closeAllResultTabs(),
        },
      ],
    });
  };

  const compactJobId =
    result && result.jobId.length > 14
      ? `${result.jobId.slice(0, 14)}…`
      : result?.jobId ?? "";

  return (
    <div className="flex h-full flex-col bg-zinc-950">
      {/* Top Bar: Result Tabs + History Switch */}
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/60 px-2">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {resultTabs.length === 0 ? (
            <button
              type="button"
              onClick={() => setResultsPanelView("results")}
              className={`flex h-6 items-center gap-1.5 rounded px-2 text-xs transition ${
                resultsPanelView === "results"
                  ? "font-medium text-zinc-200"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Table2 className="h-3.5 w-3.5 text-zinc-500" />
              <span>Results</span>
            </button>
          ) : (
            resultTabs.map((entry) => {
              const isActive =
                resultsPanelView === "results" &&
                entry.id === activeResultTabId;
              const firstLineSql =
                entry.sql
                  .trim()
                  .split(/\r?\n/)
                  .find((l) => l.trim().length > 0) ?? "";
              const tabTooltip = [
                `${entry.label} · ${entry.result.loadedRows.toLocaleString()} rows · ${formatDurationMs(entry.result.elapsedMs)}`,
                firstLineSql,
              ]
                .filter(Boolean)
                .join("\n");

              const isEditing = editingResultTabId === entry.id;
              return (
                <div
                  key={entry.id}
                  onClick={() => {
                    if (!isEditing) selectResultTab(entry.id);
                  }}
                  onMouseDown={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                    }
                  }}
                  onAuxClick={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      closeResultTab(entry.id);
                    }
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    startRenameResultTab(entry);
                  }}
                  onContextMenu={(e) => openResultTabMenu(e, entry)}
                  title={isEditing ? undefined : tabTooltip}
                  className={`group flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded border px-2 text-xs transition select-none ${
                    isActive
                      ? "border-zinc-700 bg-zinc-900 font-medium text-zinc-100"
                      : "border-transparent text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200"
                  }`}
                >
                  <Table2
                    className={`h-3 w-3 shrink-0 ${
                      isActive ? "text-sky-400" : "text-zinc-500"
                    }`}
                  />
                  {isEditing ? (
                    <input
                      type="text"
                      autoFocus
                      value={draftResultTabLabel}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => setDraftResultTabLabel(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                      onBlur={commitRenameResultTab}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitRenameResultTab();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          cancelRenameResultTab();
                        }
                      }}
                      className="w-28 rounded border border-sky-500 bg-zinc-950 px-1 py-0 text-xs text-zinc-100 outline-none"
                    />
                  ) : (
                    <span>{entry.label}</span>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeResultTab(entry.id);
                    }}
                    title="Close result"
                    className="rounded p-0.5 text-zinc-500 opacity-60 hover:bg-zinc-800 hover:text-zinc-100 group-hover:opacity-100"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {resultTabs.length > 1 && (
            <button
              type="button"
              onClick={closeAllResultTabs}
              title="Close all result tabs"
              className="rounded p-1 text-zinc-500 transition hover:bg-zinc-900 hover:text-zinc-200"
            >
              <XCircle className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              setResultsPanelView(
                resultsPanelView === "history" ? "results" : "history"
              )
            }
            className={`flex h-6 items-center gap-1 rounded border px-2 text-[11px] transition ${
              resultsPanelView === "history"
                ? "border-zinc-700 bg-zinc-800 font-medium text-zinc-100"
                : "border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <History className="h-3 w-3" />
            <span>History</span>
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {resultsPanelView === "history" ? (
          <QueryHistoryTab />
        ) : (
          <>
            {runError && editorTab && (
              <div className="mx-3 mt-2.5 flex flex-col gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-medium text-rose-200">
                    {runRestrictedIssues.length > 0 ? (
                      <Lock className="h-4 w-4 shrink-0 text-amber-400" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
                    )}
                    <span>
                      {runRestrictedIssues.length > 0
                        ? "Access Denied — Restricted Columns"
                        : "Query Error"}
                    </span>
                  </div>

                  <div className="flex items-center gap-1">
                    {copilotReady && (
                      <button
                        type="button"
                        onClick={() =>
                          void askCopilotPreset(
                            editorTab.id,
                            runRestrictedIssues.length > 0
                              ? "Rewrite this BigQuery query to avoid accessing the restricted policy-tag columns (using EXCEPT(...) or explicit non-restricted columns)."
                              : "Diagnose and fix this BigQuery query error.",
                            {
                              overrideError: runError,
                              forceIncludeError: true,
                            }
                          )
                        }
                        title="Ask GitHub Copilot to fix this error"
                        className="flex items-center gap-1 rounded border border-sky-500/35 bg-sky-500/15 px-2 py-0.5 text-[11px] text-sky-200 transition hover:bg-sky-500/25"
                      >
                        <Sparkles className="h-3 w-3 text-sky-400" />
                        <span>Ask Copilot</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        await navigator.clipboard.writeText(runError);
                        setCopiedRunError(true);
                        showToast("Copied error to clipboard", "success");
                      }}
                      title="Copy full error message"
                      className="flex items-center gap-1 rounded border border-rose-500/35 bg-zinc-950/60 px-2 py-0.5 text-[11px] text-rose-200 transition hover:bg-rose-500/20"
                    >
                      {copiedRunError ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>{copiedRunError ? "Copied" : "Copy error"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setTabRunError(editorTab.id, null)}
                      title="Dismiss error"
                      className="rounded p-0.5 text-rose-300/70 hover:bg-rose-500/20 hover:text-rose-100"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {runRestrictedIssues.length > 0 ? (
                  <div className="space-y-2">
                    <RestrictedColumnsCallout
                      issues={runRestrictedIssues}
                      onJumpToColumn={(columnName, policyTag) =>
                        window.dispatchEvent(
                          new CustomEvent("betterquery:reveal-column", {
                            detail: { columnName, policyTag },
                          })
                        )
                      }
                    />
                    <div>
                      <button
                        type="button"
                        onClick={() => setShowRawRunError((v) => !v)}
                        className="flex items-center gap-1 text-[11px] text-rose-300/80 hover:text-rose-100"
                      >
                        {showRawRunError ? (
                          <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ChevronRight className="h-3 w-3" />
                        )}
                        <span>
                          {showRawRunError
                            ? "Hide full error message"
                            : "Show full error message"}
                        </span>
                      </button>
                      {showRawRunError && (
                        <div className="mt-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap rounded border border-rose-500/20 bg-zinc-950/70 p-2 font-mono-code leading-relaxed select-text">
                          {runError}
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="max-h-48 overflow-y-auto whitespace-pre-wrap font-mono-code leading-relaxed select-text">
                    {runError}
                  </div>
                )}

                {editorTab.sessionExpired && (
                  <div>
                    <button
                      type="button"
                      onClick={() => resetExpiredSession(editorTab.id)}
                      className="flex items-center gap-1.5 rounded-md border border-violet-500/40 bg-violet-500/15 px-2.5 py-1 text-xs font-medium text-violet-200 hover:bg-violet-500/25"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Reset Expired Session &amp; Unlock Location</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="relative min-h-0 flex-1 overflow-hidden">
              {result ? (
                <VirtualDataGrid
                  result={result}
                  onStatusChange={setGridStatus}
                  onRegisterCopyMarkdown={(fn) => {
                    copyMarkdownRef.current = fn;
                  }}
                />
              ) : !runError && !running ? (
                <div className="flex h-full flex-col items-center justify-center gap-1.5 text-xs text-zinc-500">
                  <p>
                    Press{" "}
                    <kbd className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[11px] text-zinc-300">
                      Ctrl+Enter
                    </kbd>{" "}
                    to run your query, or{" "}
                    <kbd className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[11px] text-zinc-300">
                      Ctrl+T
                    </kbd>{" "}
                    to open a new tab.
                  </p>
                </div>
              ) : null}

              {running && (
                <div
                  role="status"
                  aria-live="polite"
                  className="absolute inset-0 z-30 flex items-center justify-center bg-zinc-950/65 backdrop-blur-[1px]"
                >
                  <div className="flex flex-col items-center gap-2.5 rounded-lg border border-zinc-800 bg-zinc-900/95 px-5 py-4 shadow-xl">
                    <Loader2 className="h-5 w-5 animate-spin text-sky-400" />
                    <span className="text-xs font-medium text-zinc-200">
                      {cancelling
                        ? "Cancelling query..."
                        : "Running query on BigQuery..."}
                    </span>
                    <span className="font-mono-code text-[11px] text-zinc-400">
                      {(runElapsedMs / 1000).toFixed(1)}s
                    </span>
                    {editorTab && (
                      <button
                        type="button"
                        disabled={cancelling}
                        onClick={() => void cancelQuery(editorTab.id)}
                        className="mt-0.5 flex items-center gap-1.5 rounded border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-medium text-rose-200 transition hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Square className="h-3 w-3 fill-current" />
                        <span>{cancelling ? "Cancelling" : "Cancel"}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Bottom Footer: Metadata, Telemetry & Export */}
      {resultsPanelView === "results" && activeResultTab && result && (
        <div className="flex h-7 shrink-0 items-center justify-between gap-3 border-t border-zinc-800 bg-zinc-900/50 px-2.5 text-[11px]">
          <div className="flex min-w-0 items-center gap-2 text-zinc-400">
            {gridStatus && gridStatus.activeFilterCount > 0 ? (
              <span
                title={`Showing ${gridStatus.visibleRowCount.toLocaleString()} matching rows of ${result.loadedRows.toLocaleString()} loaded rows`}
                className="font-medium text-sky-300"
              >
                {gridStatus.visibleRowCount.toLocaleString()} /{" "}
                {result.loadedRows.toLocaleString()} filtered
              </span>
            ) : (
              <span
                title={
                  result.truncated
                    ? `Grid buffers the first ${result.loadedRows.toLocaleString()} of ${result.totalRows.toLocaleString()} rows. Use Export for all rows.`
                    : `${result.loadedRows.toLocaleString()} rows loaded`
                }
                className="font-medium text-zinc-200"
              >
                {result.loadedRows.toLocaleString()}
                {result.truncated
                  ? ` / ${result.totalRows.toLocaleString()} rows`
                  : " rows"}
              </span>
            )}
            {gridStatus &&
              gridStatus.selectedRows > 0 &&
              gridStatus.selectedCols > 0 && (
                <>
                  <span className="text-zinc-700">·</span>
                  <span className="font-mono-code text-sky-300/90">
                    {gridStatus.selectedRows.toLocaleString()} ×{" "}
                    {gridStatus.selectedCols} selected
                  </span>
                </>
              )}
            <span className="text-zinc-700">·</span>
            <span>{formatDurationMs(result.elapsedMs)}</span>
            <span className="text-zinc-700">·</span>
            <span
              title={`Processed: ${formatBytes(result.totalBytesProcessed)} · Billed: ${formatBytes(result.totalBytesBilled)} · Est. Cost: ${formatCostUsd(result.estimatedCostUsd)}`}
              className="truncate"
            >
              {formatBytes(result.totalBytesProcessed)} ·{" "}
              {formatCostUsd(result.estimatedCostUsd)}
            </span>
            {result.cacheHit && (
              <span
                title="Result served from BigQuery cache"
                className="flex items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300"
              >
                <Zap className="h-2.5 w-2.5" />
                Cache
              </span>
            )}
            {result.appliedRowLimit && (
              <span className="flex items-center gap-1.5">
                <span
                  title={`BetterQuery appended LIMIT ${result.appliedRowLimit} automatically`}
                  className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300"
                >
                  Auto LIMIT {result.appliedRowLimit.toLocaleString()}
                </span>
                {result.loadedRows >= result.appliedRowLimit && (
                  <button
                    type="button"
                    onClick={() => {
                      const targetTabId = activeTabId || activeResultTab.sourceTabId;
                      if (!targetTabId) return;
                      void executeQuery(targetTabId, "current", {
                        overrideRowLimit: -1,
                        sqlOverride: activeResultTab.sql || undefined,
                      });
                    }}
                    disabled={running}
                    title="Re-run this query without the automatic row limit"
                    className="rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-50"
                  >
                    Run Unlimited
                  </button>
                )}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={!result || result.schema.length === 0}
              onClick={() => {
                if (!result || !activeResultTab) return;
                void useEdaStore.getState().openForResult({
                  resultId: result.resultId,
                  sql: activeResultTab.sql || result.querySql || null,
                  location: result.location,
                  sessionId: result.sessionId,
                  label: activeResultTab.label,
                  appliedRowLimit: result.appliedRowLimit,
                });
              }}
              title="Open Exploratory Data Analysis (EDA) on this result"
              className="flex h-5 items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-45"
            >
              <BarChart3 className="h-3 w-3 text-sky-400" />
              <span>Explore (EDA)</span>
            </button>
            <ExportMenu
              resultId={result.resultId}
              jobId={result.jobId}
              placement="up"
              onCopyAsMarkdown={async () => {
                await copyMarkdownRef.current?.();
              }}
            />
            <button
              type="button"
              onClick={() => void handleOpenConsole(result.consoleUrl)}
              title={`Open ${result.jobId} in Google Cloud Console`}
              className="flex h-5 items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-1.5 font-mono-code text-[11px] text-sky-400 hover:border-sky-500/40 hover:bg-zinc-800"
            >
              <span>{compactJobId}</span>
              <ExternalLink className="h-2.5 w-2.5" />
            </button>
            <button
              type="button"
              onClick={() => void handleCopyJobId(result.jobId)}
              title={`Copy Job ID (${result.jobId})`}
              className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            >
              {copiedJobId ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
            </button>
          </div>
        </div>
      )}

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </div>
  );
}
