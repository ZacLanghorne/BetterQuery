import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Database,
  ExternalLink,
  HardDrive,
  History,
  RotateCcw,
  Table2,
  Zap,
} from "lucide-react";
import { useState } from "react";
import { formatBytes, formatCostUsd, formatDurationMs } from "../../lib/format";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { ExportMenu } from "./ExportMenu";
import { QueryHistoryTab } from "./QueryHistoryTab";
import { VirtualDataGrid } from "./VirtualDataGrid";

export function ResultsPanel() {
  const { tabs, activeTabId, resetExpiredSession, executeQuery } =
    useWorkspaceStore();
  const [subTab, setSubTab] = useState<"results" | "history">("results");
  const [copiedJobId, setCopiedJobId] = useState(false);

  const tab = tabs.find((t) => t.id === activeTabId);
  const result = tab?.result ?? null;
  const runError = tab?.runError ?? null;
  const running = tab?.running ?? false;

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

  return (
    <div className="flex h-full flex-col bg-zinc-950">
      {/* Sub-tabs + Telemetry Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/40 px-3 py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center rounded-md border border-zinc-800 bg-zinc-950 p-0.5">
            <button
              type="button"
              onClick={() => setSubTab("results")}
              className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] transition ${
                subTab === "results"
                  ? "bg-zinc-800 font-medium text-zinc-100"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Table2 className="h-3 w-3" />
              <span>Results</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab("history")}
              className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] transition ${
                subTab === "history"
                  ? "bg-zinc-800 font-medium text-zinc-100"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <History className="h-3 w-3" />
              <span>History</span>
            </button>
          </div>

          {subTab === "results" && result && (
            <div className="flex flex-wrap items-center gap-3 text-zinc-300">
              <span className="flex items-center gap-1 font-medium text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Completed
              </span>
              <span className="flex items-center gap-1 text-zinc-400">
                <Clock className="h-3.5 w-3.5" />
                {formatDurationMs(result.elapsedMs)}
              </span>
              <span className="flex items-center gap-1 text-zinc-400">
                <HardDrive className="h-3.5 w-3.5" />
                Processed:{" "}
                <strong className="text-zinc-200">
                  {formatBytes(result.totalBytesProcessed)}
                </strong>
              </span>
              <span className="text-zinc-400">
                Billed:{" "}
                <strong className="text-zinc-200">
                  {formatBytes(result.totalBytesBilled)}
                </strong>{" "}
                ({formatCostUsd(result.estimatedCostUsd)})
              </span>
              {result.cacheHit && (
                <span className="flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] font-medium text-emerald-300">
                  <Zap className="h-3 w-3" />
                  Cache Hit
                </span>
              )}
              <span className="text-zinc-500">
                Rows: {result.loadedRows.toLocaleString()}
                {result.truncated
                  ? ` of ${result.totalRows.toLocaleString()} (buffer cap)`
                  : ""}
              </span>
              {result.appliedRowLimit && (
                <span className="flex items-center gap-1.5">
                  <span
                    title={`BetterQuery appended LIMIT ${result.appliedRowLimit} automatically`}
                    className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-300"
                  >
                    Auto LIMIT {result.appliedRowLimit.toLocaleString()}
                  </span>
                  {result.loadedRows >= result.appliedRowLimit && tab && (
                    <button
                      type="button"
                      onClick={() =>
                        void executeQuery(tab.id, "current", {
                          overrideRowLimit: -1,
                        })
                      }
                      disabled={running}
                      title="Re-run this query without the automatic row limit"
                      className="rounded border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-50"
                    >
                      Run Unlimited
                    </button>
                  )}
                </span>
              )}
            </div>
          )}

          {subTab === "results" && !result && (
            <div className="flex items-center gap-2 text-zinc-500">
              <Database className="h-3.5 w-3.5" />
              <span>
                {running
                  ? "Executing query on BigQuery..."
                  : "Results and execution telemetry will appear here."}
              </span>
            </div>
          )}
        </div>

        {subTab === "results" && result && (
          <div className="flex items-center gap-2">
            <ExportMenu resultId={result.resultId} jobId={result.jobId} />
            <div className="h-4 w-px bg-zinc-800" />
            <button
              type="button"
              onClick={() => void handleOpenConsole(result.consoleUrl)}
              title="Open job in Google Cloud Console"
              className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono-code text-[11px] text-sky-400 hover:border-sky-500/40 hover:bg-zinc-800"
            >
              <span>{result.jobId}</span>
              <ExternalLink className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => void handleCopyJobId(result.jobId)}
              title="Copy Job ID"
              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            >
              {copiedJobId ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        )}
      </div>

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {subTab === "history" ? (
          <QueryHistoryTab />
        ) : runError ? (
          <div className="m-4 space-y-3">
            <div className="flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <div className="whitespace-pre-wrap font-mono-code leading-relaxed">
                {runError}
              </div>
            </div>
            {tab?.sessionExpired && (
              <button
                type="button"
                onClick={() => resetExpiredSession(tab.id)}
                className="flex items-center gap-1.5 rounded-md border border-violet-500/40 bg-violet-500/15 px-3 py-1.5 text-xs font-medium text-violet-200 hover:bg-violet-500/25"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reset Expired Session &amp; Unlock Location</span>
              </button>
            )}
          </div>
        ) : result ? (
          <VirtualDataGrid result={result} />
        ) : (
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
        )}
      </div>
    </div>
  );
}
