import { save } from "@tauri-apps/plugin-dialog";
import { useToastStore } from "../store/useToastStore";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import { normalizeIpcError, tauriApi } from "./tauri-api";

export type ExportFormat = "csv" | "json" | "ndjson";

const EXPORT_META: Record<
  ExportFormat,
  { title: string; filterName: string; ext: string }
> = {
  csv: { title: "Export Results to CSV", filterName: "CSV File", ext: "csv" },
  json: { title: "Export Results to JSON", filterName: "JSON File", ext: "json" },
  ndjson: {
    title: "Export Results to NDJSON",
    filterName: "NDJSON File",
    ext: "ndjson",
  },
};

/** Prompts the user for a destination path matching the requested export format. */
export async function promptExportPath(
  defaultBaseName: string,
  format: ExportFormat
): Promise<string | null> {
  const meta = EXPORT_META[format];
  const sanitized =
    defaultBaseName.replace(/\.[^/.]+$/, "").replace(/[^a-zA-Z0-9._-]+/g, "_") ||
    "query_results";
  return save({
    title: meta.title,
    defaultPath: `${sanitized}.${meta.ext}`,
    filters: [{ name: meta.filterName, extensions: [meta.ext] }],
  });
}

/** Streams an already-loaded ResultStore buffer directly to disk in Rust. */
export async function exportLoadedResultToPath(
  resultId: string,
  destPath: string,
  format: ExportFormat
): Promise<number> {
  if (format === "csv") {
    return tauriApi.resultsExportCsv(resultId, destPath);
  }
  return tauriApi.resultsExportJson(resultId, destPath, format === "ndjson");
}

/** Prompts for a save location and exports a loaded query result buffer. */
export async function exportLoadedResult(
  resultId: string,
  defaultBaseName: string,
  format: ExportFormat
): Promise<{ count: number; path: string } | null> {
  const dest = await promptExportPath(defaultBaseName, format);
  if (!dest) return null;

  const count = await exportLoadedResultToPath(resultId, dest, format);
  return { count, path: dest };
}

/** Prompts for export location first, runs the active query, and exports rows to disk. */
export async function runAndExportQuery(
  tabId: string,
  format: ExportFormat,
  mode: "current" | "all" = "current"
): Promise<{ count: number; path: string } | null> {
  const showToast = useToastStore.getState().showToast;
  const workspace = useWorkspaceStore.getState();
  const tab = workspace.tabs.find((t) => t.id === tabId);
  if (!tab || !tab.sql.trim() || tab.running) {
    showToast("Nothing to export from the active tab.", "error");
    return null;
  }

  const dest = await promptExportPath(tab.title, format);
  if (!dest) return null;

  const result = await useWorkspaceStore.getState().executeQuery(tabId, mode);
  if (!result) {
    const latestTab = useWorkspaceStore
      .getState()
      .tabs.find((t) => t.id === tabId);
    if (latestTab?.runError) {
      showToast(latestTab.runError, "error", 4000);
    }
    return null;
  }

  try {
    if (result.truncated) {
      showToast(
        `Streaming all ${result.totalRows.toLocaleString()} rows to ${format.toUpperCase()}...`,
        "info",
        4000
      );
    }
    const count = await exportLoadedResultToPath(result.resultId, dest, format);
    showToast(
      `Exported ${count.toLocaleString()} row(s) to ${format.toUpperCase()}`,
      "success"
    );
    return { count, path: dest };
  } catch (err) {
    showToast(normalizeIpcError(err).message, "error", 4000);
    return null;
  }
}
