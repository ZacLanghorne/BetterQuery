import {
  Activity,
  BarChart3,
  Clock,
  Database,
  DollarSign,
  FilePlus2,
  Loader2,
  RefreshCw,
  X,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  formatBytes,
  formatCostUsd,
  formatDurationMs,
} from "../../lib/format";
import { normalizeIpcError, tauriApi } from "../../lib/tauri-api";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import type {
  HistoryWindowSummary,
  QueryHistoryStats,
} from "../../types/ipc";

interface JobHistoryStatsModalProps {
  open: boolean;
  onClose: () => void;
}

type ChartMetric = "bytes" | "cost" | "runs";

interface ChartBarPoint {
  key: string;
  axisLabel: string;
  tooltipLabel: string;
  runCount: number;
  successCount: number;
  errorCount: number;
  cacheHitCount: number;
  bytesProcessed: number;
  costUsd: number;
}

const RANGE_OPTIONS: { label: string; days: number | null }[] = [
  { label: "Today", days: 1 },
  { label: "7 Days", days: 7 },
  { label: "30 Days", days: 30 },
  { label: "90 Days", days: 90 },
  { label: "All Time", days: null },
];

function metricValue(
  point: { bytesProcessed: number; costUsd: number; runCount: number },
  metric: ChartMetric
): number {
  switch (metric) {
    case "cost":
      return point.costUsd;
    case "runs":
      return point.runCount;
    case "bytes":
    default:
      return point.bytesProcessed;
  }
}

function formatMetricValue(val: number, metric: ChartMetric): string {
  switch (metric) {
    case "cost":
      return formatCostUsd(val);
    case "runs":
      return `${val.toLocaleString()} run${val === 1 ? "" : "s"}`;
    case "bytes":
    default:
      return formatBytes(val);
  }
}

function formatShortDate(isoDate: string): string {
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  return `${parts[1]}/${parts[2]}`;
}

export function JobHistoryStatsModal({
  open,
  onClose,
}: JobHistoryStatsModalProps) {
  const { createTab } = useWorkspaceStore();
  const [rangeDays, setRangeDays] = useState<number | null>(30);
  const [metric, setMetric] = useState<ChartMetric>("bytes");
  const [stats, setStats] = useState<QueryHistoryStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hoveredBar, setHoveredBar] = useState<ChartBarPoint | null>(null);

  const loadStats = useCallback(async (days: number | null) => {
    setLoading(true);
    setError(null);
    try {
      const res = await tauriApi.historyStats(days);
      setStats(res);
    } catch (err) {
      setError(normalizeIpcError(err).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setHoveredBar(null);
    void loadStats(rangeDays);
  }, [open, rangeDays, loadStats]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const isHourly = rangeDays === 1;

  const chartPoints = useMemo<ChartBarPoint[]>(() => {
    if (!stats) return [];
    if (isHourly) {
      return stats.todayHourly.map((h) => ({
        key: `hr-${h.hour}`,
        axisLabel: h.label,
        tooltipLabel: `Today ${h.label}–${String(h.hour).padStart(2, "0")}:59`,
        runCount: h.runCount,
        successCount: h.successCount,
        errorCount: h.errorCount,
        cacheHitCount: h.cacheHitCount,
        bytesProcessed: h.bytesProcessed,
        costUsd: h.costUsd,
      }));
    }
    return stats.daily.map((d) => ({
      key: d.date,
      axisLabel: formatShortDate(d.date),
      tooltipLabel: d.date,
      runCount: d.runCount,
      successCount: d.successCount,
      errorCount: d.errorCount,
      cacheHitCount: d.cacheHitCount,
      bytesProcessed: d.bytesProcessed,
      costUsd: d.costUsd,
    }));
  }, [stats, isHourly]);

  const maxChartMetric = useMemo(() => {
    if (chartPoints.length === 0) return 0;
    return chartPoints.reduce(
      (max, p) => Math.max(max, metricValue(p, metric)),
      0
    );
  }, [chartPoints, metric]);

  const maxProjectBytes = useMemo(() => {
    if (!stats || stats.byProject.length === 0) return 0;
    return stats.byProject.reduce(
      (max, p) => Math.max(max, p.bytesProcessed),
      0
    );
  }, [stats]);

  if (!open) return null;

  const summaryCards: {
    label: string;
    days: number | null;
    summary: HistoryWindowSummary | undefined;
  }[] = [
    { label: "Today", days: 1, summary: stats?.today },
    { label: "Last 7 Days", days: 7, summary: stats?.last7Days },
    { label: "Last 30 Days", days: 30, summary: stats?.last30Days },
    { label: "All Time", days: null, summary: stats?.allTime },
  ];

  const selected = stats?.selectedRange;
  const cacheHitPct =
    selected && selected.runCount > 0
      ? Math.round((selected.cacheHitCount / selected.runCount) * 100)
      : 0;
  const successPct =
    selected && selected.runCount > 0
      ? Math.round((selected.successCount / selected.runCount) * 100)
      : 0;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-500/15 ring-1 ring-sky-500/30">
              <BarChart3 className="h-4 w-4 text-sky-400" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                Job History Usage &amp; Spend Stats
              </h2>
              <p className="text-[11px] text-zinc-500">
                Aggregated from local BigQuery job history across all profiles
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border border-zinc-800 bg-zinc-900 p-0.5 text-[11px]">
              {RANGE_OPTIONS.map((opt) => (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() => setRangeDays(opt.days)}
                  className={`rounded px-2.5 py-1 font-medium transition ${
                    rangeDays === opt.days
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
              onClick={() => void loadStats(rangeDays)}
              disabled={loading}
              title="Refresh stats"
              className="rounded-md border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  loading ? "animate-spin text-sky-400" : ""
                }`}
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {error ? (
            <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 p-3 text-rose-300">
              {error}
            </div>
          ) : loading && !stats ? (
            <div className="flex h-56 flex-col items-center justify-center gap-2 text-zinc-400">
              <Loader2 className="h-6 w-6 animate-spin text-sky-400" />
              <span>Calculating job history metrics...</span>
            </div>
          ) : stats ? (
            <>
              {/* 4 Window Summary Cards */}
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                {summaryCards.map((card) => {
                  const active = rangeDays === card.days;
                  const s = card.summary;
                  return (
                    <button
                      key={card.label}
                      type="button"
                      onClick={() => setRangeDays(card.days)}
                      className={`rounded-lg border p-3 text-left transition ${
                        active
                          ? "border-sky-500/50 bg-sky-500/10"
                          : "border-zinc-800 bg-zinc-900/40 hover:border-zinc-700 hover:bg-zinc-900/70"
                      }`}
                    >
                      <div className="flex items-center justify-between text-[11px] text-zinc-400">
                        <span className="font-medium">{card.label}</span>
                        <span className="font-mono-code text-[10px] text-zinc-500">
                          {(s?.runCount ?? 0).toLocaleString()} run
                          {(s?.runCount ?? 0) === 1 ? "" : "s"}
                        </span>
                      </div>
                      <div className="mt-1.5 font-mono-code text-base font-semibold text-zinc-100">
                        {formatBytes(s?.totalBytesProcessed ?? 0)}
                      </div>
                      <div className="mt-0.5 flex items-center justify-between text-[11px] text-zinc-400">
                        <span>Est. {formatCostUsd(s?.totalCostUsd ?? 0)}</span>
                        {(s?.cacheHitCount ?? 0) > 0 && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] text-emerald-400">
                            <Zap className="h-2.5 w-2.5" />
                            {s?.cacheHitCount} cached
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Active Range Health Strip */}
              {selected && (
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border border-zinc-800 bg-zinc-900/35 px-3.5 py-2 text-[11px] text-zinc-300">
                  <span className="inline-flex items-center gap-1.5">
                    <Database className="h-3.5 w-3.5 text-sky-400" />
                    <span className="text-zinc-500">Billed:</span>
                    <strong className="font-mono-code text-zinc-100">
                      {formatBytes(selected.totalBytesBilled)}
                    </strong>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <DollarSign className="h-3.5 w-3.5 text-emerald-400" />
                    <span className="text-zinc-500">Est. Spend:</span>
                    <strong className="font-mono-code text-zinc-100">
                      {formatCostUsd(selected.totalCostUsd)}
                    </strong>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Activity className="h-3.5 w-3.5 text-violet-400" />
                    <span className="text-zinc-500">Success Rate:</span>
                    <strong className="font-mono-code text-zinc-100">
                      {selected.runCount > 0 ? `${successPct}%` : "—"}
                    </strong>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Zap className="h-3.5 w-3.5 text-emerald-400" />
                    <span className="text-zinc-500">Cache Hits:</span>
                    <strong className="font-mono-code text-zinc-100">
                      {selected.runCount > 0 ? `${cacheHitPct}%` : "—"}
                    </strong>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Clock className="h-3.5 w-3.5 text-amber-400" />
                    <span className="text-zinc-500">Avg Duration:</span>
                    <strong className="font-mono-code text-zinc-100">
                      {selected.runCount > 0
                        ? formatDurationMs(Math.round(selected.avgElapsedMs))
                        : "—"}
                    </strong>
                  </span>
                </div>
              )}

              {/* Usage Trend Chart (Hourly Today / Daily Multi-Day) */}
              <div className="rounded-lg border border-zinc-800 bg-zinc-900/30 p-3.5">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-zinc-100">
                      {isHourly ? "Hourly Usage Today" : "Daily Usage Over Time"}
                    </div>
                    <div className="text-[11px] text-zinc-500">
                      {hoveredBar
                        ? `${hoveredBar.tooltipLabel}: ${formatBytes(hoveredBar.bytesProcessed)} · ${formatCostUsd(hoveredBar.costUsd)} · ${hoveredBar.runCount} run${hoveredBar.runCount === 1 ? "" : "s"}${hoveredBar.cacheHitCount > 0 ? ` (${hoveredBar.cacheHitCount} cached)` : ""}${hoveredBar.errorCount > 0 ? ` · ${hoveredBar.errorCount} failed` : ""}`
                        : isHourly
                          ? "24-hour breakdown (local time) · Hover a bar for hourly details"
                          : rangeDays === null && stats.daily.length >= 90
                            ? `Showing last ${stats.daily.length} days (All Time totals above) · Hover a bar for daily breakdown`
                            : `Showing ${stats.daily.length} day${stats.daily.length === 1 ? "" : "s"} · Hover a bar for daily breakdown`}
                    </div>
                  </div>
                  <div className="inline-flex rounded-md border border-zinc-800 bg-zinc-900 p-0.5 text-[11px]">
                    {(
                      [
                        { id: "bytes", label: "Bytes Processed" },
                        { id: "cost", label: "Est. Cost" },
                        { id: "runs", label: "Runs" },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setMetric(m.id)}
                        className={`rounded px-2 py-0.5 font-medium transition ${
                          metric === m.id
                            ? "bg-sky-600 text-white"
                            : "text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                {chartPoints.length === 0 || maxChartMetric === 0 ? (
                  <div className="flex h-36 items-center justify-center rounded border border-dashed border-zinc-800 text-[11px] text-zinc-500">
                    No {metric === "runs" ? "query runs" : "processed bytes"} recorded in this timeframe.
                  </div>
                ) : (
                  <div>
                    <div
                      className={`flex h-36 items-end gap-1 border-b border-zinc-800 pb-1 ${
                        chartPoints.length <= 3 ? "justify-center" : ""
                      }`}
                    >
                      {chartPoints.map((point) => {
                        const val = metricValue(point, metric);
                        const pct =
                          maxChartMetric > 0 ? (val / maxChartMetric) * 100 : 0;
                        const heightPct = val > 0 ? Math.max(4, pct) : 0;
                        return (
                          <div
                            key={point.key}
                            onMouseEnter={() => setHoveredBar(point)}
                            onMouseLeave={() => setHoveredBar(null)}
                            title={`${point.tooltipLabel}: ${formatMetricValue(val, metric)} (${point.runCount} runs)`}
                            className="group flex h-full min-w-[4px] max-w-20 flex-1 flex-col justify-end"
                          >
                            <div
                              style={{ height: `${heightPct}%` }}
                              className={`w-full rounded-t-xs transition-colors ${
                                val === 0
                                  ? "bg-zinc-800/40"
                                  : point.errorCount > 0 &&
                                      point.successCount === 0
                                    ? "bg-rose-500/70 group-hover:bg-rose-400"
                                    : "bg-sky-500/75 group-hover:bg-sky-400"
                              }`}
                            />
                          </div>
                        );
                      })}
                    </div>
                    {isHourly ? (
                      <div className="mt-1 flex items-center justify-between font-mono-code text-[10px] text-zinc-500">
                        <span>00:00</span>
                        <span>12:00</span>
                        <span>
                          Peak: {formatMetricValue(maxChartMetric, metric)}
                        </span>
                        <span>23:00</span>
                      </div>
                    ) : chartPoints.length === 1 ? (
                      <div className="mt-1 flex items-center justify-between font-mono-code text-[10px] text-zinc-500">
                        <span>Today ({chartPoints[0].axisLabel})</span>
                        <span>
                          Peak: {formatMetricValue(maxChartMetric, metric)}
                        </span>
                      </div>
                    ) : (
                      <div className="mt-1 flex items-center justify-between font-mono-code text-[10px] text-zinc-500">
                        <span>{chartPoints[0].axisLabel}</span>
                        <span>
                          Peak: {formatMetricValue(maxChartMetric, metric)}
                        </span>
                        <span>
                          {chartPoints[chartPoints.length - 1].axisLabel}
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Billing Project Breakdown + Heaviest Queries */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="rounded-lg border border-zinc-800 bg-zinc-900/30 p-3.5">
                  <div className="mb-2.5 font-semibold text-zinc-100">
                    By Billing Project
                  </div>
                  {stats.byProject.length === 0 ? (
                    <div className="py-6 text-center text-[11px] text-zinc-500">
                      No runs recorded in this timeframe.
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {stats.byProject.map((proj) => {
                        const pct =
                          maxProjectBytes > 0
                            ? Math.max(
                                2,
                                Math.round(
                                  (proj.bytesProcessed / maxProjectBytes) * 100
                                )
                              )
                            : 0;
                        return (
                          <div key={proj.billingProjectId} className="space-y-1">
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="truncate font-mono-code text-zinc-200">
                                {proj.billingProjectId}
                              </span>
                              <span className="shrink-0 font-mono-code text-zinc-400">
                                {formatBytes(proj.bytesProcessed)} ·{" "}
                                {formatCostUsd(proj.costUsd)} ·{" "}
                                {proj.runCount} run
                                {proj.runCount === 1 ? "" : "s"}
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                              <div
                                style={{ width: `${pct}%` }}
                                className="h-full rounded-full bg-sky-500/80"
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="rounded-lg border border-zinc-800 bg-zinc-900/30 p-3.5">
                  <div className="mb-2.5 font-semibold text-zinc-100">
                    Heaviest Queries in Range
                  </div>
                  {stats.heaviestQueries.length === 0 ? (
                    <div className="py-6 text-center text-[11px] text-zinc-500">
                      No runs recorded in this timeframe.
                    </div>
                  ) : (
                    <div className="divide-y divide-zinc-800/80">
                      {stats.heaviestQueries.map((item) => (
                        <div
                          key={item.id}
                          className="flex items-start justify-between gap-2 py-2 first:pt-0 last:pb-0"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2 text-[10px]">
                              <span className="font-mono-code font-semibold text-sky-300">
                                {formatBytes(item.bytesProcessed ?? 0)}
                              </span>
                              <span className="text-zinc-400">
                                {formatCostUsd(item.estimatedCostUsd)}
                              </span>
                              <span className="text-zinc-500">
                                {new Date(
                                  item.startedAt * 1000
                                ).toLocaleDateString()}
                              </span>
                            </div>
                            <pre className="mt-0.5 line-clamp-1 font-mono-code text-[11px] text-zinc-300">
                              {item.sqlText.trim()}
                            </pre>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              void createTab(item.sqlText);
                              onClose();
                            }}
                            title="Open query in a new editor tab"
                            className="inline-flex shrink-0 items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[10px] text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100"
                          >
                            <FilePlus2 className="h-3 w-3 text-sky-400" />
                            <span>Open</span>
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
