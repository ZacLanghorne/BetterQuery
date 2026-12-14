import {
  ChevronDown,
  ChevronUp,
  Download,
  FileJson,
  FileSpreadsheet,
  FileText,
  Loader2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { exportLoadedResult, type ExportFormat } from "../../lib/result-export";
import { normalizeIpcError } from "../../lib/tauri-api";
import { useToastStore } from "../../store/useToastStore";

interface ExportMenuProps {
  resultId: string;
  jobId: string;
  placement?: "up" | "down";
  onCopyAsMarkdown?: () => Promise<void>;
}

export function ExportMenu({
  resultId,
  jobId,
  placement = "down",
  onCopyAsMarkdown,
}: ExportMenuProps) {
  const [open, setOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { showToast } = useToastStore();

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: PointerEvent) => {
      if (
        containerRef.current &&
        e.target instanceof Node &&
        containerRef.current.contains(e.target)
      ) {
        return;
      }
      setOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };

    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open]);

  const handleExport = async (format: ExportFormat) => {
    setOpen(false);
    setExporting(true);
    try {
      const outcome = await exportLoadedResult(resultId, jobId, format);
      if (outcome) {
        showToast(
          `Exported ${outcome.count.toLocaleString()} rows to ${format.toUpperCase()}`,
          "success"
        );
      }
    } catch (err) {
      showToast(normalizeIpcError(err).message, "error", 4000);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={exporting}
        title="Export query results (CSV, JSON, or NDJSON)"
        className="flex h-6 items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 text-[11px] text-zinc-200 transition hover:border-zinc-700 hover:bg-zinc-800 disabled:opacity-50"
      >
        {exporting ? (
          <Loader2 className="h-3 w-3 animate-spin text-sky-400" />
        ) : (
          <Download className="h-3 w-3 text-emerald-400" />
        )}
        <span>{exporting ? "Exporting..." : "Export"}</span>
        {placement === "up" ? (
          <ChevronUp className="h-3 w-3 text-zinc-500" />
        ) : (
          <ChevronDown className="h-3 w-3 text-zinc-500" />
        )}
      </button>

      {open && (
        <div
          className={`absolute right-0 z-50 w-44 rounded-lg border border-zinc-800 bg-zinc-950 py-1 text-xs shadow-2xl ${
            placement === "up" ? "bottom-full mb-1" : "top-full mt-1"
          }`}
        >
          <button
            type="button"
            onClick={() => void handleExport("csv")}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-zinc-200 hover:bg-zinc-900"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-400" />
            <span>Export as CSV</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExport("json")}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-zinc-200 hover:bg-zinc-900"
          >
            <FileJson className="h-3.5 w-3.5 text-amber-400" />
            <span>Export as JSON</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExport("ndjson")}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-zinc-200 hover:bg-zinc-900"
          >
            <Download className="h-3.5 w-3.5 text-sky-400" />
            <span>Export as NDJSON</span>
          </button>
          {onCopyAsMarkdown && (
            <>
              <div className="my-1 border-t border-zinc-800" />
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  void onCopyAsMarkdown();
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-zinc-200 hover:bg-zinc-900"
              >
                <FileText className="h-3.5 w-3.5 text-sky-400" />
                <span>Copy as Markdown</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
