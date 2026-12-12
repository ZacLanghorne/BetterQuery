import { Copy, Sigma, X } from "lucide-react";
import { formatStatNumber, formatStatPercent } from "../../lib/grid-tools";
import { useToastStore } from "../../store/useToastStore";
import type { SelectionStatsResponse } from "../../types/ipc";

interface SelectionStatsDrawerProps {
  open: boolean;
  stats: SelectionStatsResponse | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
}

export function SelectionStatsDrawer({
  open,
  stats,
  loading,
  error,
  onClose,
}: SelectionStatsDrawerProps) {
  const { showToast } = useToastStore();

  if (!open) return null;

  const copyStatValue = async (label: string, value: string) => {
    await navigator.clipboard.writeText(value);
    showToast(`Copied ${label}: ${value}`, "success");
  };

  const copySummary = async () => {
    if (!stats) return;
    const lines = [
      `Selection: ${stats.selectedRows.toLocaleString()} row(s) x ${stats.selectedCols} col(s)`,
      `Count: ${stats.totalCells.toLocaleString()}`,
      `Non-Null: ${stats.nonNullCount.toLocaleString()}`,
      `Null: ${stats.nullCount.toLocaleString()}`,
      `Distinct: ${stats.distinctCount.toLocaleString()}${stats.distinctTruncated ? "+" : ""}`,
      `Numeric Cells: ${stats.numericCount.toLocaleString()}`,
      `Sum: ${formatStatNumber(stats.sum)}`,
      ...(stats.selectedCols === 1 && stats.pctOfColumnTotal !== null
        ? [
            `% of Col Total: ${formatStatPercent(stats.pctOfColumnTotal)} (of ${formatStatNumber(stats.columnTotalSum)})`,
          ]
        : []),
      `Average: ${formatStatNumber(stats.avg)}`,
      `Median: ${formatStatNumber(stats.median)}`,
      `Std Dev (Sample): ${formatStatNumber(stats.stdDev)}`,
      `Min: ${formatStatNumber(stats.min)}`,
      `Max: ${formatStatNumber(stats.max)}`,
    ];
    await navigator.clipboard.writeText(lines.join("\n"));
    showToast("Copied selection calculations", "success");
  };

  return (
    <aside className="flex w-80 shrink-0 flex-col border-l border-zinc-800 bg-zinc-950">
      <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
          <Sigma className="h-3.5 w-3.5 text-sky-400" />
          <span>Calculations</span>
          {loading && (
            <span className="text-[10px] font-normal text-zinc-500">
              Updating...
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {stats && (
            <button
              type="button"
              onClick={() => void copySummary()}
              title="Copy calculations summary"
              className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
            >
              <Copy className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3 text-xs">
        {error ? (
          <div className="rounded-lg border border-red-900/50 bg-red-950/30 p-3 text-[11px] text-red-300">
            {error}
          </div>
        ) : !stats ? (
          <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/30 p-3 text-[11px] leading-relaxed text-zinc-400">
            Select cells in the results grid to see live calculations (
            <span className="text-zinc-200">SUM</span>,{" "}
            <span className="text-zinc-200">AVERAGE</span>,{" "}
            <span className="text-zinc-200">MEDIAN</span>,{" "}
            <span className="text-zinc-200">STD DEV</span>,{" "}
            <span className="text-zinc-200">MIN</span>,{" "}
            <span className="text-zinc-200">MAX</span>, counts). Use click &amp;
            drag, <code className="text-zinc-300">Shift+Arrow</code>, or{" "}
            <code className="text-zinc-300">Ctrl+A</code>.
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between rounded-md border border-zinc-800 bg-zinc-900/60 px-2.5 py-1.5 text-[11px] text-zinc-300">
              <span>Selected Range</span>
              <span className="font-mono-code text-sky-300">
                {stats.selectedRows.toLocaleString()}
                {stats.totalVisibleRows > 0
                  ? ` / ${stats.totalVisibleRows.toLocaleString()} (${formatStatPercent((stats.selectedRows / stats.totalVisibleRows) * 100)})`
                  : ""}{" "}
                × {stats.selectedCols}
              </span>
            </div>

            {/* Numeric Metrics */}
            <div>
              <div className="mb-1.5 flex items-center justify-between text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
                <span>Numeric Summary</span>
                <span>{stats.numericCount.toLocaleString()} numeric</span>
              </div>
              {stats.numericCount === 0 ? (
                <div className="rounded-lg border border-zinc-800/70 bg-zinc-900/30 px-3 py-2.5 text-[11px] text-zinc-500">
                  No numeric values in selection.
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  {[
                    {
                      label: "SUM",
                      raw: stats.sum,
                      title: "Click to copy exact value",
                    },
                    {
                      label: "AVERAGE",
                      raw: stats.avg,
                      title: "Click to copy exact value",
                    },
                    {
                      label: "MEDIAN",
                      raw: stats.median,
                      title: "Median (50th percentile) — click to copy exact value",
                    },
                    {
                      label: "STD DEV",
                      raw: stats.stdDev,
                      title:
                        stats.stdDev !== null
                          ? "Sample standard deviation (STDEV.S) — click to copy exact value"
                          : "Requires at least 2 numeric values",
                    },
                    {
                      label: "MIN",
                      raw: stats.min,
                      title: "Click to copy exact value",
                    },
                    {
                      label: "MAX",
                      raw: stats.max,
                      title: "Click to copy exact value",
                    },
                  ].map((item) => {
                    const formatted = formatStatNumber(item.raw);
                    return (
                      <button
                        key={item.label}
                        type="button"
                        disabled={item.raw === null}
                        onClick={() =>
                          void copyStatValue(
                            item.label,
                            item.raw !== null ? String(item.raw) : formatted
                          )
                        }
                        title={item.title}
                        className="group rounded-lg border border-zinc-800 bg-zinc-900/50 p-2 text-left transition hover:border-zinc-700 hover:bg-zinc-900 disabled:opacity-60"
                      >
                        <div className="flex items-center justify-between text-[10px] text-zinc-500">
                          <span>{item.label}</span>
                          <Copy className="h-2.5 w-2.5 opacity-0 group-hover:opacity-100" />
                        </div>
                        <div className="mt-0.5 truncate font-mono-code text-xs font-semibold text-zinc-100">
                          {formatted}
                        </div>
                      </button>
                    );
                  })}
                  {stats.selectedCols === 1 &&
                    stats.pctOfColumnTotal !== null && (
                      <button
                        type="button"
                        onClick={() =>
                          void copyStatValue(
                            "% OF COL TOTAL",
                            formatStatPercent(stats.pctOfColumnTotal)
                          )
                        }
                        title={`Share of total ${formatStatNumber(stats.columnTotalSum)}${stats.columnTotalTruncated ? " (loaded rows)" : ""} — click to copy`}
                        className="group col-span-2 rounded-lg border border-sky-500/30 bg-sky-500/10 p-2 text-left transition hover:border-sky-500/50 hover:bg-sky-500/15"
                      >
                        <div className="flex items-center justify-between text-[10px] text-sky-300">
                          <span>% OF COL TOTAL</span>
                          <Copy className="h-2.5 w-2.5 opacity-0 group-hover:opacity-100" />
                        </div>
                        <div className="mt-0.5 flex items-baseline justify-between gap-2">
                          <span className="font-mono-code text-xs font-semibold text-zinc-100">
                            {formatStatPercent(stats.pctOfColumnTotal)}
                          </span>
                          <span className="truncate font-mono-code text-[10px] text-zinc-400">
                            of {formatStatNumber(stats.columnTotalSum)}
                            {stats.columnTotalTruncated ? " (loaded)" : ""}
                          </span>
                        </div>
                      </button>
                    )}
                </div>
              )}
            </div>

            {/* Cell Counts */}
            <div>
              <div className="mb-1.5 text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
                Cell Counts
              </div>
              <div className="divide-y divide-zinc-900 rounded-lg border border-zinc-800 bg-zinc-900/40 text-[11px]">
                <CountRow label="Count (All)" value={stats.totalCells.toLocaleString()} />
                <CountRow
                  label="Non-Null"
                  value={stats.nonNullCount.toLocaleString()}
                />
                <CountRow label="Null" value={stats.nullCount.toLocaleString()} />
                <CountRow
                  label="Distinct (Non-Null)"
                  value={`${stats.distinctCount.toLocaleString()}${stats.distinctTruncated ? "+" : ""}`}
                />
              </div>
            </div>

            {/* Per-column breakdown */}
            {stats.perColumn.length > 1 && (
              <div>
                <div className="mb-1.5 text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
                  By Column ({stats.perColumn.length})
                </div>
                <div className="space-y-2">
                  {stats.perColumn.map((col, idx) => (
                    <div
                      key={`${col.colIdx}_${col.columnName}_${idx}`}
                      className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-2 text-[11px]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-zinc-200">
                          {col.columnName}
                        </span>
                        <span className="shrink-0 rounded bg-zinc-800 px-1 py-0.2 text-[9px] text-zinc-400">
                          {col.fieldType}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono-code text-[10px] text-zinc-400">
                        <span>Non-Null: {col.nonNullCount.toLocaleString()}</span>
                        <span>
                          Distinct: {col.distinctCount.toLocaleString()}
                          {col.distinctTruncated ? "+" : ""}
                        </span>
                      </div>
                      {col.numericCount > 0 && (
                        <div className="mt-1.5 grid grid-cols-2 gap-x-2 gap-y-0.5 border-t border-zinc-800/80 pt-1.5 font-mono-code text-[10px]">
                          <div className="truncate text-zinc-300">
                            <span className="text-zinc-500">SUM </span>
                            {formatStatNumber(col.sum)}
                          </div>
                          <div className="truncate text-zinc-300">
                            <span className="text-zinc-500">AVG </span>
                            {formatStatNumber(col.avg)}
                          </div>
                          <div className="truncate text-zinc-300">
                            <span className="text-zinc-500">MED </span>
                            {formatStatNumber(col.median)}
                          </div>
                          <div className="truncate text-zinc-300">
                            <span className="text-zinc-500">SD </span>
                            {formatStatNumber(col.stdDev)}
                          </div>
                          <div className="truncate text-zinc-300">
                            <span className="text-zinc-500">MIN </span>
                            {formatStatNumber(col.min)}
                          </div>
                          <div className="truncate text-zinc-300">
                            <span className="text-zinc-500">MAX </span>
                            {formatStatNumber(col.max)}
                          </div>
                          {col.pctOfColumnTotal !== null && (
                            <div className="col-span-2 truncate text-sky-300">
                              <span className="text-zinc-500">% OF TOTAL </span>
                              {formatStatPercent(col.pctOfColumnTotal)}
                              <span className="text-zinc-500">
                                {" "}
                                (of {formatStatNumber(col.columnTotalSum)})
                              </span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

function CountRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between px-2.5 py-1.5">
      <span className="text-zinc-400">{label}</span>
      <span className="font-mono-code text-zinc-100">{value}</span>
    </div>
  );
}
