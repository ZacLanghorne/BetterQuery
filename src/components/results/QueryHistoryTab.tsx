import { openUrl } from "@tauri-apps/plugin-opener";
import {
  BarChart3,
  Clock,
  Copy,
  ExternalLink,
  FilePlus2,
  RefreshCw,
  Search,
  Star,
  TerminalSquare,
  Trash2,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  buildBigQueryConsoleJobUrl,
  formatBytes,
  formatCostUsd,
  formatDurationMs,
} from "../../lib/format";
import { openSaveQueryFavouriteModal } from "../explorer/SaveQueryFavouriteModal";
import { normalizeIpcError, tauriApi } from "../../lib/tauri-api";
import { useToastStore } from "../../store/useToastStore";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import type { HistoryStatusFilter, QueryHistoryEntry } from "../../types/ipc";
import {
  ContextMenu,
  type ContextMenuItem,
  type ContextMenuState,
} from "../ui/ContextMenu";
import { JobHistoryStatsModal } from "./JobHistoryStatsModal";

const STATUS_FILTER_OPTIONS: { value: HistoryStatusFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "success", label: "Success" },
  { value: "error", label: "Failed" },
  { value: "cached", label: "Cached" },
  { value: "cancelled", label: "Cancelled" },
];

export function QueryHistoryTab() {
  const { createTab } = useWorkspaceStore();
  const { showToast } = useToastStore();
  const [entries, setEntries] = useState<QueryHistoryEntry[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<HistoryStatusFilter>("all");
  const [loading, setLoading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const loadHistory = useCallback(
    async (q: string, filter: HistoryStatusFilter) => {
      setLoading(true);
      try {
        const list = await tauriApi.historyList(100, q, filter);
        setEntries(list);
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    void loadHistory(search, statusFilter);
  }, [loadHistory, search, statusFilter]);

  useEffect(() => {
    if (!confirmClear) return;
    const timer = window.setTimeout(() => setConfirmClear(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmClear]);

  const handleClearHistory = async () => {
    setClearing(true);
    try {
      const deleted = await tauriApi.historyClear();
      setEntries([]);
      setConfirmClear(false);
      showToast(
        deleted > 0
          ? `Cleared ${deleted.toLocaleString()} history entr${deleted === 1 ? "y" : "ies"}`
          : "History is already empty",
        "success"
      );
    } catch (err) {
      showToast(normalizeIpcError(err).message, "error", 4000);
    } finally {
      setClearing(false);
    }
  };

  const handleOpenBigQueryJob = useCallback(async (item: QueryHistoryEntry) => {
    if (!item.jobId) return;
    const url = buildBigQueryConsoleJobUrl(
      item.billingProjectId,
      item.location,
      item.jobId
    );
    try {
      await openUrl(url);
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }, []);

  const openHistoryContextMenu = (
    e: React.MouseEvent,
    item: QueryHistoryEntry
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const items: ContextMenuItem[] = [
      {
        kind: "action",
        id: "hist-open",
        label: "Open in New Tab",
        icon: <FilePlus2 className="h-3.5 w-3.5 text-sky-400" />,
        onSelect: () => createTab(item.sqlText).then(() => undefined),
      },
      {
        kind: "action",
        id: "hist-copy-sql",
        label: "Copy Query",
        icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
        onSelect: async () => {
          await navigator.clipboard.writeText(item.sqlText);
          showToast("Copied query", "success");
        },
      },
      {
        kind: "action",
        id: "hist-insert-sql",
        label: "Insert Query at Cursor",
        icon: <TerminalSquare className="h-3.5 w-3.5 text-zinc-400" />,
        onSelect: () => {
          window.dispatchEvent(
            new CustomEvent("betterquery:insert-sql", { detail: item.sqlText })
          );
        },
      },
      {
        kind: "action",
        id: "hist-save-fav",
        label: "Save Query to Favourites...",
        icon: <Star className="h-3.5 w-3.5 text-amber-400" />,
        onSelect: () => openSaveQueryFavouriteModal(item.sqlText),
      },
    ];

    if (item.errorMessage) {
      const errMsg = item.errorMessage;
      items.push({
        kind: "action",
        id: "hist-copy-error",
        label: "Copy Error Message",
        icon: <Copy className="h-3.5 w-3.5 text-rose-400" />,
        onSelect: async () => {
          await navigator.clipboard.writeText(errMsg);
          showToast("Copied error message", "success");
        },
      });
    }

    if (item.jobId) {
      const jobId = item.jobId;
      items.push(
        { kind: "separator", id: "sep-hist-job" },
        {
          kind: "action",
          id: "hist-open-bq-job",
          label: "Open Job in BigQuery Console",
          icon: <ExternalLink className="h-3.5 w-3.5 text-sky-400" />,
          onSelect: () => handleOpenBigQueryJob(item),
        },
        {
          kind: "action",
          id: "hist-copy-job",
          label: "Copy Job ID",
          icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
          onSelect: async () => {
            await navigator.clipboard.writeText(jobId);
            showToast("Copied Job ID", "success");
          },
        }
      );
    }

    setContextMenu({ x: e.clientX, y: e.clientY, items });
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800 bg-zinc-900/30 px-3 py-2">
        <div className="relative min-w-[180px] max-w-sm flex-1">
          <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-zinc-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter query history or job ID..."
            className="w-full rounded-md border border-zinc-800 bg-zinc-950 py-1.5 pr-3 pl-8 text-xs text-zinc-200 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
          />
        </div>
        <div className="inline-flex rounded-md border border-zinc-800 bg-zinc-950 p-0.5 text-[11px]">
          {STATUS_FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => setStatusFilter(opt.value)}
              className={`rounded px-2 py-1 font-medium transition ${
                statusFilter === opt.value
                  ? "bg-sky-600 text-white"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setStatsOpen(true)}
          title="View hourly & daily GB processed, cost, and job stats"
          className="flex items-center gap-1.5 rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200 hover:border-sky-500/40 hover:bg-sky-500/10 hover:text-sky-200"
        >
          <BarChart3 className="h-3.5 w-3.5 text-sky-400" />
          <span>Stats</span>
        </button>
        <button
          type="button"
          onClick={() => void loadHistory(search, statusFilter)}
          className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
        {confirmClear ? (
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={clearing}
              onClick={() => void handleClearHistory()}
              className="flex items-center gap-1 rounded border border-rose-500/50 bg-rose-500/20 px-2.5 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/30 disabled:opacity-50"
            >
              <Trash2 className="h-3 w-3" />
              <span>{clearing ? "Clearing..." : "Confirm clear?"}</span>
            </button>
            <button
              type="button"
              disabled={clearing}
              onClick={() => setConfirmClear(false)}
              className="rounded border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-400 hover:text-zinc-200"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={clearing}
            onClick={() => setConfirmClear(true)}
            title="Clear all saved query history"
            className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-400 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-200 disabled:opacity-50"
          >
            <Trash2 className="h-3 w-3" />
            <span>Clear</span>
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto divide-y divide-zinc-900">
        {entries.length === 0 ? (
          <div className="flex h-full items-center justify-center text-xs text-zinc-500">
            {search.trim().length > 0 || statusFilter !== "all"
              ? "No query runs match the current filter."
              : "No query runs recorded yet."}
          </div>
        ) : (
          entries.map((item) => (
            <div
              key={item.id}
              onContextMenu={(e) => openHistoryContextMenu(e, item)}
              className="flex items-start justify-between gap-4 px-3 py-2.5 text-xs hover:bg-zinc-900/40"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium uppercase ${
                      item.status === "success"
                        ? "bg-emerald-500/15 text-emerald-300"
                        : item.status === "cancelled"
                          ? "bg-amber-500/15 text-amber-300"
                          : "bg-rose-500/15 text-rose-300"
                    }`}
                  >
                    {item.status}
                  </span>
                  <span className="flex items-center gap-1 text-zinc-400">
                    <Clock className="h-3 w-3" />
                    {formatDurationMs(item.elapsedMs)}
                  </span>
                  {item.bytesProcessed !== null && (
                    <span className="text-zinc-400">
                      {formatBytes(item.bytesProcessed)} (
                      {formatCostUsd(item.estimatedCostUsd)})
                    </span>
                  )}
                  {item.cacheHit && (
                    <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                      <Zap className="h-2.5 w-2.5" />
                      Cached
                    </span>
                  )}
                  {item.sessionId && (
                    <span className="rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] text-violet-300">
                      Session
                    </span>
                  )}
                  <span className="text-[11px] text-zinc-500">
                    {new Date(item.startedAt * 1000).toLocaleString()}
                  </span>
                  {item.jobId && (
                    <button
                      type="button"
                      onClick={() => void handleOpenBigQueryJob(item)}
                      title={`Open job ${item.jobId} in BigQuery Console`}
                      className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono-code text-[10px] text-sky-300 transition hover:border-sky-500/40 hover:bg-sky-500/10 hover:text-sky-200"
                    >
                      <span>
                        {item.jobId.length > 24
                          ? `${item.jobId.slice(0, 24)}…`
                          : item.jobId}
                      </span>
                      <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                    </button>
                  )}
                </div>

                <pre className="line-clamp-2 whitespace-pre-wrap font-mono-code text-[11px] text-zinc-200">
                  {item.sqlText}
                </pre>

                {item.errorMessage && (
                  <div className="flex items-center gap-1.5">
                    <p
                      title={item.errorMessage}
                      className="min-w-0 flex-1 truncate text-[11px] text-rose-400"
                    >
                      {item.errorMessage}
                    </p>
                    <button
                      type="button"
                      onClick={async () => {
                        await navigator.clipboard.writeText(item.errorMessage!);
                        showToast("Copied error message", "success");
                      }}
                      title="Copy full error message"
                      className="inline-flex shrink-0 items-center gap-1 rounded border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 text-[10px] text-rose-300 transition hover:bg-rose-500/20"
                    >
                      <Copy className="h-2.5 w-2.5" />
                      <span>Copy error</span>
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => void createTab(item.sqlText)}
                title="Open SQL in a new tab"
                className="flex shrink-0 items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800"
              >
                <FilePlus2 className="h-3 w-3" />
                <span>Open</span>
              </button>
            </div>
          ))
        )}
      </div>

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
      <JobHistoryStatsModal
        open={statsOpen}
        onClose={() => setStatsOpen(false)}
      />
    </div>
  );
}
