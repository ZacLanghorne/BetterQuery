import { Code2, Loader2, Play, Square } from "lucide-react";
import { formatBytes, formatCostUsd, formatDurationMs } from "../../lib/format";
import { useEdaStore } from "../../store/useEdaStore";

function formatPreviewCell(val: unknown): string {
  if (val === null || val === undefined) return "NULL";
  if (typeof val === "boolean") return val ? "true" : "false";
  if (typeof val === "number") return val.toLocaleString("en-US");
  if (typeof val === "string") return val;
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

export function EdaPreviewView() {
  const {
    scope,
    previewResult,
    previewLoading,
    previewError,
    previewLimit,
    loadPreview,
    cancelInFlight,
    ejectToSql,
  } = useEdaStore();

  const isLocal = scope?.mode === "local";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-950/90 px-4 py-2 text-xs">
        <div className="flex items-center gap-3 text-[11px] text-zinc-400">
          <label className="flex items-center gap-1.5">
            <span>Rows:</span>
            <select
              value={previewLimit}
              onChange={(e) => {
                const lim = Number(e.target.value);
                if (isLocal) {
                  void loadPreview(lim);
                } else {
                  useEdaStore.setState({ previewLimit: lim });
                }
              }}
              className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-1 text-[11px] text-zinc-200 outline-none"
            >
              {[50, 100, 200].map((lim) => (
                <option key={lim} value={lim}>
                  {lim}
                </option>
              ))}
            </select>
          </label>

          {previewResult && (
            <span>
              Showing {previewResult.rows.length.toLocaleString()} row(s)
              {previewResult.totalMatching !== null
                ? ` of ${previewResult.totalMatching.toLocaleString()}`
                : ""}
              {" · "}
              {formatDurationMs(previewResult.elapsedMs)}
              {!isLocal && previewResult.bytesProcessed !== null
                ? ` · Scanned ${formatBytes(previewResult.bytesProcessed)} (${formatCostUsd(previewResult.estimatedCostUsd)})`
                : ""}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {previewLoading ? (
            <button
              type="button"
              onClick={() => void cancelInFlight()}
              className="inline-flex items-center gap-1 rounded border border-red-500/40 bg-red-500/15 px-3 py-1 text-xs font-medium text-red-200 hover:bg-red-500/25"
            >
              <Square className="h-3 w-3 fill-current" />
              <span>Cancel</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void loadPreview()}
              className="inline-flex items-center gap-1.5 rounded bg-sky-600 px-3 py-1 text-xs font-medium text-white hover:bg-sky-500"
            >
              <Play className="h-3 w-3 fill-current" />
              <span>{previewResult ? "Refresh Preview" : "Load Preview"}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void ejectToSql({ kind: "filtered_data" })}
            className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:border-zinc-700 hover:bg-zinc-800"
          >
            <Code2 className="h-3.5 w-3.5 text-sky-400" />
            <span>Open in SQL</span>
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-auto p-4">
        {previewLoading ? (
          <div className="flex items-center justify-center gap-2 py-16 text-xs text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
            <span>Fetching sample rows...</span>
          </div>
        ) : previewError ? (
          <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-200">
            {previewError}
          </div>
        ) : !previewResult ? (
          <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-900/30 p-8 text-center text-xs text-zinc-400">
            Click <strong className="text-sky-300">Load Preview</strong> to inspect
            filtered sample rows using the current EDA scope.
          </div>
        ) : previewResult.rows.length === 0 ? (
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-8 text-center text-xs text-zinc-500">
            No rows match the active filters.
          </div>
        ) : (
          <div className="overflow-auto rounded-lg border border-zinc-800">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-zinc-900 text-[11px] text-zinc-300">
                <tr>
                  <th className="w-10 border-b border-zinc-800 px-2.5 py-2 text-right font-mono-code text-zinc-500">
                    #
                  </th>
                  {previewResult.columns.map((col, idx) => (
                    <th
                      key={`${idx}-${col.name}`}
                      className="border-b border-zinc-800 px-3 py-2 font-mono-code font-semibold whitespace-nowrap"
                    >
                      <span>{col.name}</span>
                      <span className="ml-1.5 text-[10px] font-normal text-zinc-500">
                        {col.fieldType}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {previewResult.rows.map((row, rIdx) => (
                  <tr key={rIdx} className="hover:bg-zinc-900/60">
                    <td className="px-2.5 py-1.5 text-right font-mono-code text-[10px] text-zinc-500">
                      {rIdx + 1}
                    </td>
                    {row.map((cell, cIdx) => {
                      const formatted = formatPreviewCell(cell);
                      return (
                        <td
                          key={cIdx}
                          title={formatted}
                          className={`max-w-xs truncate px-3 py-1.5 font-mono-code text-[11px] ${
                            cell === null || cell === undefined
                              ? "italic text-zinc-500"
                              : "text-zinc-200"
                          }`}
                        >
                          {formatted}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
