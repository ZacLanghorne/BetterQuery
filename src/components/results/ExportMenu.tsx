import { save } from "@tauri-apps/plugin-dialog";
import { Download, FileJson, FileSpreadsheet, Loader2 } from "lucide-react";
import { useState } from "react";
import { normalizeIpcError, tauriApi } from "../../lib/tauri-api";

interface ExportMenuProps {
  resultId: string;
  jobId: string;
}

export function ExportMenu({ resultId, jobId }: ExportMenuProps) {
  const [exporting, setExporting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const handleExportCsv = async () => {
    const dest = await save({
      title: "Export Results to CSV",
      defaultPath: `${jobId}.csv`,
      filters: [{ name: "CSV File", extensions: ["csv"] }],
    });
    if (!dest) return;

    setExporting(true);
    setStatusMsg(null);
    try {
      const count = await tauriApi.resultsExportCsv(resultId, dest);
      setStatusMsg(`Exported ${count.toLocaleString()} rows to CSV`);
    } catch (err) {
      setStatusMsg(normalizeIpcError(err).message);
    } finally {
      setExporting(false);
      window.setTimeout(() => setStatusMsg(null), 3500);
    }
  };

  const handleExportJson = async (ndjson: boolean) => {
    const ext = ndjson ? "ndjson" : "json";
    const dest = await save({
      title: ndjson ? "Export Results to NDJSON" : "Export Results to JSON",
      defaultPath: `${jobId}.${ext}`,
      filters: [{ name: ndjson ? "NDJSON File" : "JSON File", extensions: [ext] }],
    });
    if (!dest) return;

    setExporting(true);
    setStatusMsg(null);
    try {
      const count = await tauriApi.resultsExportJson(resultId, dest, ndjson);
      setStatusMsg(`Exported ${count.toLocaleString()} rows to ${ext.toUpperCase()}`);
    } catch (err) {
      setStatusMsg(normalizeIpcError(err).message);
    } finally {
      setExporting(false);
      window.setTimeout(() => setStatusMsg(null), 3500);
    }
  };

  return (
    <div className="flex items-center gap-1.5">
      {statusMsg && (
        <span className="max-w-52 truncate text-[11px] text-emerald-300">
          {statusMsg}
        </span>
      )}
      <button
        type="button"
        onClick={() => void handleExportCsv()}
        disabled={exporting}
        title="Export all loaded rows to CSV"
        className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800 disabled:opacity-50"
      >
        {exporting ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <FileSpreadsheet className="h-3 w-3 text-emerald-400" />
        )}
        <span>CSV</span>
      </button>

      <button
        type="button"
        onClick={() => void handleExportJson(false)}
        disabled={exporting}
        title="Export all loaded rows to JSON array"
        className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800 disabled:opacity-50"
      >
        <FileJson className="h-3 w-3 text-amber-400" />
        <span>JSON</span>
      </button>

      <button
        type="button"
        onClick={() => void handleExportJson(true)}
        disabled={exporting}
        title="Export all loaded rows to Newline-Delimited JSON"
        className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800 disabled:opacity-50"
      >
        <Download className="h-3 w-3 text-sky-400" />
        <span>NDJSON</span>
      </button>
    </div>
  );
}
