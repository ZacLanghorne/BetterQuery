import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileJson,
  FilePlus2,
  FileSpreadsheet,
  History,
  RotateCcw,
  Star,
  Table2,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import { useEffect, useState } from "react";
import { formatBytes, formatCostUsd, formatDurationMs } from "../../lib/format";
import { exportLoadedResult, type ExportFormat } from "../../lib/result-export";
import { normalizeIpcError } from "../../lib/tauri-api";
import { useToastStore } from "../../store/useToastStore";
import {
  type ResultTabEntry,
  useWorkspaceStore,
} from "../../store/useWorkspaceStore";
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
    closeResultTab,
    closeOtherResultTabs,
    closeAllResultTabs,
    setResultsPanelView,
    createTab,
    resetExpiredSession,
    setTabRunError,
    executeQuery,
  } = useWorkspaceStore();
  const { showToast } = useToastStore();

  const [copiedJobId, setCopiedJobId] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [gridStatus, setGridStatus] = useState<GridStatusInfo | null>(null);

  const editorTab = tabs.find((t) => t.id === activeTabId);
  const activeResultTab =
    resultTabs.find((r) => r.id === activeResultTabId) ?? null;
  const result = activeResultTab?.result ?? null;
  const runError = editorTab?.runError ?? null;
  const running = editorTab?.running ?? false;

  useEffect(() => {
    setGridStatus(null);
  }, [result?.resultId]);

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

              return (
                <div
                  key={entry.id}
                  onClick={() => selectResultTab(entry.id)}
                  onAuxClick={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      closeResultTab(entry.id);
                    }
                  }}
                  onContextMenu={(e) => openResultTabMenu(e, entry)}
                  title={tabTooltip}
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
                  <span>{entry.label}</span>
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
              <div className="mx-3 mt-2.5 flex items-start justify-between gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                <div className="flex min-w-0 items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                  <div className="space-y-2">
                    <div className="whitespace-pre-wrap font-mono-code leading-relaxed">
                      {runError}
                    </div>
                    {editorTab.sessionExpired && (
                      <button
                        type="button"
                        onClick={() => resetExpiredSession(editorTab.id)}
                        className="flex items-center gap-1.5 rounded-md border border-violet-500/40 bg-violet-500/15 px-2.5 py-1 text-xs font-medium text-violet-200 hover:bg-violet-500/25"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>Reset Expired Session &amp; Unlock Location</span>
                      </button>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setTabRunError(editorTab.id, null)}
                  title="Dismiss error"
                  className="rounded p-0.5 text-rose-300/70 hover:bg-rose-500/20 hover:text-rose-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-hidden">
              {result ? (
                <VirtualDataGrid
                  result={result}
                  onStatusChange={setGridStatus}
                />
              ) : !runError ? (
                <div className="flex h-full flex-col items-center justify-center gap-1.5 text-xs text-zinc-500">
                  <p>
                    {running ? (
                      "Executing query on BigQuery..."
                    ) : (
                      <>
                        Press{" "}
                        <kbd className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[11px] text-zinc-300">
                          Ctrl+Enter
                        </kbd>{" "}
                        to run your query, or{" "}
                        <kbd className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[11px] text-zinc-300">
                          Ctrl+T
                        </kbd>{" "}
                        to open a new tab.
                      </>
                    )}
                  </p>
                </div>
              ) : null}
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
            <ExportMenu
              resultId={result.resultId}
              jobId={result.jobId}
              placement="up"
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
