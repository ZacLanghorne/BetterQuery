import { listen } from "@tauri-apps/api/event";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  FolderUp,
  Layers,
  Loader2,
  Play,
  Table2,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatBytes, formatDurationMs } from "../../lib/format";
import { normalizeIpcError, tauriApi } from "../../lib/tauri-api";
import { useAuthStore } from "../../store/useAuthStore";
import { useExplorerStore } from "../../store/useExplorerStore";
import { useToastStore } from "../../store/useToastStore";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import type {
  CachedDatasetSummary,
  CsvUploadOptions,
  UploadDestinationKind,
  UploadFilePreview,
  UploadProgressEvent,
  UploadSourceFormat,
  UploadTableResult,
  UploadWriteDisposition,
} from "../../types/ipc";

export const UPLOAD_DATA_MODAL_EVENT = "betterquery:open-upload-data-modal";

export interface UploadModalPreset {
  filePath?: string;
  destinationKind?: UploadDestinationKind;
  projectId?: string;
  datasetId?: string;
  tableId?: string;
  writeDisposition?: UploadWriteDisposition;
}

export function openUploadDataModal(preset?: UploadModalPreset): void {
  window.dispatchEvent(
    new CustomEvent<UploadModalPreset | undefined>(UPLOAD_DATA_MODAL_EVENT, {
      detail: preset,
    })
  );
}

const DEFAULT_CSV_OPTIONS: CsvUploadOptions = {
  fieldDelimiter: ",",
  skipLeadingRows: 1,
  quote: '"',
  allowQuotedNewlines: true,
  allowJaggedRows: false,
  maxBadRecords: 0,
  encoding: "UTF-8",
};

const DELIMITER_PRESETS = [
  { label: "Comma (,)", value: "," },
  { label: "Tab (\\t)", value: "\t" },
  { label: "Pipe (|)", value: "|" },
  { label: "Semicolon (;)", value: ";" },
];

const LOCATION_OPTIONS = [
  "US",
  "EU",
  "us-central1",
  "us-east1",
  "us-west1",
  "europe-west1",
  "europe-west2",
  "europe-west4",
  "asia-northeast1",
  "asia-southeast1",
  "australia-southeast1",
];

function createDefaultCsvOptions(filePath?: string): CsvUploadOptions {
  const lower = filePath?.trim().toLowerCase() ?? "";
  return {
    ...DEFAULT_CSV_OPTIONS,
    fieldDelimiter: lower.endsWith(".tsv") ? "\t" : ",",
  };
}

function isValidTableName(value: string): boolean {
  const trimmed = value.trim();
  return /^[A-Za-z0-9_]{1,1024}$/.test(trimmed);
}

function formatBadgeLabel(format: UploadSourceFormat): string {
  switch (format) {
    case "excel":
      return "EXCEL";
    case "parquet":
      return "PARQUET";
    default:
      return "CSV / TEXT";
  }
}

function formatBadgeIcon(format: UploadSourceFormat) {
  switch (format) {
    case "excel":
      return <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-400" />;
    case "parquet":
      return <Layers className="h-3.5 w-3.5 text-violet-400" />;
    default:
      return <FileText className="h-3.5 w-3.5 text-sky-400" />;
  }
}

export function UploadDataModal() {
  const { profile } = useAuthStore();
  const { projects, refreshDataset } = useExplorerStore();
  const {
    tabs,
    activeTabId,
    sessionId,
    sessionLocation,
    adoptActiveSession,
    createTab,
  } = useWorkspaceStore();
  const { showToast } = useToastStore();

  const [open, setOpen] = useState(false);
  const [filePath, setFilePath] = useState("");
  const [preview, setPreview] = useState<UploadFilePreview | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);

  const [csvOptions, setCsvOptions] = useState<CsvUploadOptions>(
    DEFAULT_CSV_OPTIONS
  );
  const [customDelimiter, setCustomDelimiter] = useState(false);
  const [advancedCsvOpen, setAdvancedCsvOpen] = useState(false);
  const [sheetName, setSheetName] = useState<string>("");
  const [excelHasHeader, setExcelHasHeader] = useState(true);

  const [destinationKind, setDestinationKind] =
    useState<UploadDestinationKind>("session_temp");
  const [projectId, setProjectId] = useState("");
  const [manualProject, setManualProject] = useState(false);
  const [datasetId, setDatasetId] = useState("");
  const [manualDataset, setManualDataset] = useState(false);
  const [datasets, setDatasets] = useState<CachedDatasetSummary[]>([]);
  const [loadingDatasets, setLoadingDatasets] = useState(false);
  const [tableId, setTableId] = useState("");
  const [writeDisposition, setWriteDisposition] =
    useState<UploadWriteDisposition>("WRITE_TRUNCATE");
  const [location, setLocation] = useState("US");

  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState<UploadProgressEvent | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [result, setResult] = useState<UploadTableResult | null>(null);
  const [copiedFqn, setCopiedFqn] = useState(false);

  const openRef = useRef(open);
  openRef.current = open;
  const uploadingRef = useRef(uploading);
  uploadingRef.current = uploading;
  const activeUploadIdRef = useRef<string | null>(null);
  const inspectSeqRef = useRef(0);
  const autoSuggestedTableRef = useRef<string>("");
  const tableLockedByPresetRef = useRef(false);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? null,
    [tabs, activeTabId]
  );

  const activeSessionId = sessionId ?? activeTab?.sessionId ?? null;
  const activeSessionLocation =
    sessionLocation ?? (activeSessionId ? activeTab?.location ?? null : null);

  const projectOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    const add = (id?: string | null) => {
      const clean = id?.trim();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      list.push(clean);
    };
    add(profile?.billingProjectId);
    for (const p of projects) {
      add(p.projectId);
    }
    return list;
  }, [profile?.billingProjectId, projects]);

  const runInspect = useCallback(
    async (
      targetPath: string,
      opts: {
        sheet?: string | null;
        csv?: CsvUploadOptions;
      } = {}
    ) => {
      const cleanPath = targetPath.trim();
      if (!cleanPath) {
        setPreview(null);
        setInspectError(null);
        return;
      }
      const seq = ++inspectSeqRef.current;
      setInspecting(true);
      setInspectError(null);
      try {
        const res = await tauriApi.uploadInspectFile({
          filePath: cleanPath,
          sheetName: opts.sheet ?? null,
          csvOptions: opts.csv ?? null,
        });
        if (seq !== inspectSeqRef.current) return;
        setPreview(res);
        setSheetName(res.selectedSheet ?? res.sheetNames[0] ?? "");
        if (!tableLockedByPresetRef.current) {
          setTableId((prev) => {
            const cleanPrev = prev.trim();
            if (
              cleanPrev.length === 0 ||
              cleanPrev === autoSuggestedTableRef.current
            ) {
              autoSuggestedTableRef.current = res.suggestedTableName;
              return res.suggestedTableName;
            }
            return prev;
          });
        }
      } catch (err) {
        if (seq !== inspectSeqRef.current) return;
        setPreview(null);
        setInspectError(normalizeIpcError(err).message);
      } finally {
        if (seq === inspectSeqRef.current) {
          setInspecting(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    const onOpen = (event: Event) => {
      const preset = (event as CustomEvent<UploadModalPreset | undefined>).detail;
      const ws = useWorkspaceStore.getState();
      const auth = useAuthStore.getState();
      const explorer = useExplorerStore.getState();
      const currentTab = ws.tabs.find((t) => t.id === ws.activeTabId) ?? null;
      const wsSessionId = ws.sessionId ?? currentTab?.sessionId ?? null;
      const wsSessionLoc =
        ws.sessionLocation ?? (wsSessionId ? currentTab?.location ?? null : null);

      if (openRef.current && uploadingRef.current) {
        useToastStore
          .getState()
          .showToast("An upload is already in progress.", "info", 3000);
        return;
      }

      if (openRef.current && preset?.filePath && !preset.projectId && !preset.datasetId) {
        const nextCsv = createDefaultCsvOptions(preset.filePath);
        setFilePath(preset.filePath);
        setCsvOptions(nextCsv);
        setCustomDelimiter(false);
        setSheetName("");
        setExcelHasHeader(true);
        setResult(null);
        setUploadError(null);
        setProgress(null);
        autoSuggestedTableRef.current = "";
        void runInspect(preset.filePath, { csv: nextCsv });
        return;
      }

      const defaultDest: UploadDestinationKind =
        preset?.destinationKind ??
        (preset?.projectId || preset?.datasetId || preset?.tableId
          ? "permanent"
          : ws.sessionEnabled || wsSessionId
            ? "session_temp"
            : "permanent");

      const defaultProject =
        preset?.projectId?.trim() ||
        auth.profile?.billingProjectId?.trim() ||
        explorer.projects[0]?.projectId ||
        "";

      const defaultLoc =
        wsSessionLoc ||
        currentTab?.location ||
        auth.profile?.defaultLocation ||
        "US";

      const presetFilePath = preset?.filePath?.trim() ?? "";
      const initialCsv = createDefaultCsvOptions(presetFilePath);

      setOpen(true);
      setFilePath(presetFilePath);
      setPreview(null);
      setInspectError(null);
      setCsvOptions(initialCsv);
      setCustomDelimiter(false);
      setAdvancedCsvOpen(false);
      setSheetName("");
      setExcelHasHeader(true);
      setDestinationKind(defaultDest);
      setProjectId(defaultProject);
      setManualProject(
        Boolean(
          defaultProject &&
            defaultProject !== auth.profile?.billingProjectId &&
            !explorer.projects.some((p) => p.projectId === defaultProject)
        )
      );
      setDatasetId(preset?.datasetId?.trim() ?? "");
      setManualDataset(false);
      setTableId(preset?.tableId?.trim() ?? "");
      tableLockedByPresetRef.current = Boolean(preset?.tableId?.trim());
      autoSuggestedTableRef.current = "";
      setWriteDisposition(
        preset?.writeDisposition ??
          (preset?.tableId?.trim() ? "WRITE_APPEND" : "WRITE_TRUNCATE")
      );
      setLocation(defaultLoc);
      setUploading(false);
      activeUploadIdRef.current = null;
      setProgress(null);
      setUploadError(null);
      setResult(null);
      setCopiedFqn(false);

      if (presetFilePath) {
        void runInspect(presetFilePath, { csv: initialCsv });
      }
    };

    window.addEventListener(UPLOAD_DATA_MODAL_EVENT, onOpen);
    return () => {
      window.removeEventListener(UPLOAD_DATA_MODAL_EVENT, onOpen);
    };
  }, [runInspect]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !uploading) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, uploading]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    try {
      void listen<UploadProgressEvent>("upload://progress", (event) => {
        const evt = event.payload;
        if (!evt || evt.uploadId !== activeUploadIdRef.current) return;
        setProgress(evt);
      })
        .then((fn) => {
          if (disposed) {
            fn();
          } else {
            unlisten = fn;
          }
        })
        .catch(() => {});
    } catch {
      // Ignore outside Tauri runtime
    }
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!open || destinationKind !== "permanent") return;
    const cleanProject = projectId.trim();
    if (!cleanProject) {
      setDatasets([]);
      return;
    }
    let cancelled = false;
    setLoadingDatasets(true);
    void tauriApi
      .explorerListDatasets({ projectId: cleanProject, offset: 0, limit: 500 })
      .then((res) => {
        if (cancelled) return;
        setDatasets(res.items);
        if (
          res.items.length > 0 &&
          !datasetId.trim() &&
          !manualDataset
        ) {
          setDatasetId(res.items[0].datasetId);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDatasets([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingDatasets(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, destinationKind, projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-inspect CSV when options change after initial load
  useEffect(() => {
    if (!open || !filePath || preview?.detectedFormat !== "csv") return;
    const handle = window.setTimeout(() => {
      void runInspect(filePath, { csv: csvOptions });
    }, 160);
    return () => window.clearTimeout(handle);
  }, [csvOptions]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleBrowseFile = async () => {
    if (uploading) return;
    try {
      const selected = await openFileDialog({
        multiple: false,
        title: "Choose CSV, Excel, or Parquet file",
        filters: [
          {
            name: "Data Files (CSV, TSV, Excel, Parquet)",
            extensions: ["csv", "tsv", "txt", "xlsx", "xls", "xlsb", "parquet"],
          },
          { name: "All Files", extensions: ["*"] },
        ],
      });
      if (typeof selected !== "string" || !selected.trim()) return;
      const nextCsv = createDefaultCsvOptions(selected);
      setFilePath(selected);
      setCsvOptions(nextCsv);
      setCustomDelimiter(false);
      setSheetName("");
      setExcelHasHeader(true);
      setResult(null);
      setUploadError(null);
      setProgress(null);
      tableLockedByPresetRef.current = false;
      autoSuggestedTableRef.current = "";
      void runInspect(selected, { csv: nextCsv });
    } catch (err) {
      setInspectError(normalizeIpcError(err).message);
    }
  };

  const handleSheetChange = (nextSheet: string) => {
    setSheetName(nextSheet);
    if (filePath) {
      void runInspect(filePath, {
        sheet: nextSheet,
        csv: {
          ...csvOptions,
          skipLeadingRows: excelHasHeader ? 1 : 0,
        },
      });
    }
  };

  const handleExcelHeaderToggle = (checked: boolean) => {
    setExcelHasHeader(checked);
    if (filePath) {
      void runInspect(filePath, {
        sheet: sheetName || null,
        csv: {
          ...csvOptions,
          skipLeadingRows: checked ? 1 : 0,
        },
      });
    }
  };

  const handleCancelUpload = async () => {
    const id = activeUploadIdRef.current;
    if (!id) return;
    try {
      await tauriApi.uploadCancel(id);
    } catch {
      // Ignore cancel error if already completed
    }
  };

  const handleUpload = async () => {
    if (!preview || !filePath.trim()) {
      setUploadError("Please choose a file to upload first.");
      return;
    }
    if (!profile?.billingProjectId?.trim()) {
      setUploadError(
        "No active Billing Project is configured. Open Connection Settings first."
      );
      return;
    }
    const cleanTable = tableId.trim();
    if (!isValidTableName(cleanTable)) {
      setUploadError(
        "Table name must be 1–1024 characters of letters, digits, or underscores."
      );
      return;
    }
    if (destinationKind === "permanent") {
      if (!projectId.trim()) {
        setUploadError("Target Project ID is required for permanent tables.");
        return;
      }
      if (!datasetId.trim()) {
        setUploadError("Target Dataset ID is required for permanent tables.");
        return;
      }
    }

    const uploadId = crypto.randomUUID();
    activeUploadIdRef.current = uploadId;
    setUploading(true);
    setUploadError(null);
    setResult(null);
    setProgress({
      uploadId,
      phase:
        destinationKind === "session_temp" && !activeSessionId
          ? "bootstrapping_session"
          : preview.detectedFormat === "excel"
            ? "converting_excel"
            : "uploading",
      bytesUploaded: 0,
      totalBytes: preview.sizeBytes,
      message: "Preparing upload...",
    });

    try {
      const trimmedDataset = datasetId.trim();
      const matchedDataset =
        datasets.find((d) => d.datasetId === trimmedDataset) ??
        datasets.find(
          (d) => d.datasetId.toLowerCase() === trimmedDataset.toLowerCase()
        );
      const selectedDatasetLocation = matchedDataset?.location?.trim() || null;

      const effectiveLocation: string | null =
        destinationKind === "session_temp"
          ? activeSessionLocation || location || "US"
          : selectedDatasetLocation;

      const res = await tauriApi.uploadTableData({
        uploadId,
        filePath,
        sourceFormat: preview.detectedFormat,
        destinationKind,
        projectId: destinationKind === "permanent" ? projectId.trim() : null,
        datasetId: destinationKind === "permanent" ? datasetId.trim() : null,
        tableId: cleanTable,
        location: effectiveLocation,
        sessionId:
          destinationKind === "session_temp" ? activeSessionId : null,
        writeDisposition,
        sheetName:
          preview.detectedFormat === "excel" ? sheetName || null : null,
        excelHasHeader:
          preview.detectedFormat === "excel" ? excelHasHeader : null,
        csvOptions: preview.detectedFormat === "csv" ? csvOptions : null,
      });

      setResult(res);

      if (res.destinationKind === "session_temp" && res.sessionId) {
        adoptActiveSession(
          res.sessionId,
          res.location || effectiveLocation || "US",
          res.fqn
        );
      } else if (res.destinationKind === "permanent") {
        void refreshDataset(res.projectId, res.datasetId).catch(() => {});
      }

      const rowSummary =
        res.outputRows !== null
          ? `${res.outputRows.toLocaleString()} rows`
          : "Data";
      showToast(`${rowSummary} uploaded to ${res.fqn}`, "success", 4000);
    } catch (err) {
      setUploadError(normalizeIpcError(err).message);
    } finally {
      setUploading(false);
      activeUploadIdRef.current = null;
    }
  };

  if (!open) return null;

  const progressPct =
    progress && progress.totalBytes > 0
      ? Math.min(
          100,
          Math.max(0, Math.round((progress.bytesUploaded / progress.totalBytes) * 100))
        )
      : null;

  const datasetNamesMatchList = datasets.some(
    (d) => d.datasetId === datasetId.trim()
  );

  const canUpload =
    !uploading &&
    !inspecting &&
    Boolean(preview) &&
    isValidTableName(tableId) &&
    (destinationKind === "session_temp" ||
      (Boolean(projectId.trim()) && Boolean(datasetId.trim())));

  return (
    <div
      onClick={() => {
        if (!uploading) setOpen(false);
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[1px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
            <Upload className="h-4 w-4 text-sky-400" />
            <span>Upload Data to BigQuery</span>
            {preview && (
              <span className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[10px] font-medium text-zinc-300">
                {formatBadgeIcon(preview.detectedFormat)}
                <span>{formatBadgeLabel(preview.detectedFormat)}</span>
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={uploading}
            onClick={() => setOpen(false)}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-xs">
          {/* Completed Result Summary */}
          {result ? (
            <div className="space-y-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4">
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-emerald-200">
                    Upload Complete
                  </div>
                  <div className="mt-1 font-mono-code text-xs break-all text-zinc-100">
                    {result.fqn}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2">
                  <div className="text-[10px] uppercase tracking-wide text-zinc-500">
                    Rows Loaded
                  </div>
                  <div className="mt-0.5 text-sm font-semibold text-zinc-100 tabular-nums">
                    {result.outputRows !== null
                      ? result.outputRows.toLocaleString()
                      : "—"}
                  </div>
                </div>
                <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2">
                  <div className="text-[10px] uppercase tracking-wide text-zinc-500">
                    Stored Size
                  </div>
                  <div className="mt-0.5 text-sm font-semibold text-zinc-100 tabular-nums">
                    {formatBytes(result.outputBytes)}
                  </div>
                </div>
                <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2">
                  <div className="text-[10px] uppercase tracking-wide text-zinc-500">
                    Duration
                  </div>
                  <div className="mt-0.5 text-sm font-semibold text-zinc-100 tabular-nums">
                    {formatDurationMs(result.elapsedMs)}
                  </div>
                </div>
                <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2">
                  <div className="text-[10px] uppercase tracking-wide text-zinc-500">
                    Location
                  </div>
                  <div className="mt-0.5 text-sm font-semibold text-zinc-100">
                    {result.location || "US"}
                  </div>
                </div>
              </div>

              {result.sessionCreated && (
                <div className="rounded-md border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-[11px] text-sky-200">
                  Started a new BigQuery session and attached it to your open tabs so you can query{" "}
                  <span className="font-mono-code font-semibold">{result.fqn}</span>{" "}
                  immediately.
                </div>
              )}

              {result.badRecords !== null && result.badRecords > 0 && (
                <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                  Skipped {result.badRecords.toLocaleString()} malformed record(s) within your configured max bad records threshold.
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void createTab(
                        `SELECT * FROM ${result.fqn} LIMIT 100;`,
                        result.tableId
                      );
                      setOpen(false);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>Query Table</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(result.fqn);
                      setCopiedFqn(true);
                      window.setTimeout(() => setCopiedFqn(false), 1800);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-200 hover:border-zinc-700"
                  >
                    {copiedFqn ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5 text-zinc-400" />
                    )}
                    <span>{copiedFqn ? "Copied" : "Copy Table Name"}</span>
                  </button>
                  {result.consoleUrl && (
                    <button
                      type="button"
                      onClick={() => void openUrl(result.consoleUrl)}
                      className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-200 hover:border-zinc-700"
                    >
                      <ExternalLink className="h-3.5 w-3.5 text-zinc-400" />
                      <span>Cloud Console</span>
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setResult(null);
                    setProgress(null);
                    setUploadError(null);
                  }}
                  className="rounded-md border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
                >
                  Upload Another
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* 1. Source File Selection */}
              <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-900/40 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
                      1. Source File
                    </div>
                    <div className="text-[11px] text-zinc-500">
                      CSV, TSV, Excel (.xlsx/.xls/.xlsb), or Apache Parquet — streamed directly from disk with BigQuery auto-detected schema.
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => void handleBrowseFile()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:border-sky-500/60 hover:bg-zinc-800 disabled:opacity-50"
                  >
                    <FolderUp className="h-3.5 w-3.5 text-sky-400" />
                    <span>{filePath ? "Change File..." : "Choose File..."}</span>
                  </button>
                </div>

                {filePath ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium text-zinc-100">
                        {preview?.fileName || filePath.split(/[\\/]/).pop()}
                      </div>
                      <div className="truncate font-mono-code text-[10px] text-zinc-500">
                        {filePath}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 text-[11px] text-zinc-400">
                      {preview && (
                        <span className="rounded bg-zinc-900 px-2 py-0.5 tabular-nums">
                          {formatBytes(preview.sizeBytes)}
                        </span>
                      )}
                      {inspecting && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                      )}
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => void handleBrowseFile()}
                    className="flex w-full flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-zinc-700 bg-zinc-950/60 px-4 py-6 text-center transition hover:border-sky-500/60 hover:bg-zinc-900/60"
                  >
                    <Upload className="h-5 w-5 text-sky-400" />
                    <span className="text-xs font-medium text-zinc-200">
                      Click to browse for a CSV, TSV, Excel, or Parquet file
                    </span>
                    <span className="text-[11px] text-zinc-500">
                      Or drag and drop a data file onto the BetterQuery editor window
                    </span>
                  </button>
                )}

                {inspectError && (
                  <div className="flex items-start gap-2 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                    <span className="break-words">{inspectError}</span>
                  </div>
                )}

                {/* Format Options */}
                {preview?.detectedFormat === "csv" && (
                  <div className="space-y-2.5 border-t border-zinc-800/80 pt-2.5">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                          Delimiter
                        </label>
                        <div className="flex flex-wrap gap-1">
                          {DELIMITER_PRESETS.map((preset) => {
                            const selected =
                              !customDelimiter &&
                              csvOptions.fieldDelimiter === preset.value;
                            return (
                              <button
                                key={preset.label}
                                type="button"
                                disabled={uploading}
                                onClick={() => {
                                  setCustomDelimiter(false);
                                  setCsvOptions((prev) => ({
                                    ...prev,
                                    fieldDelimiter: preset.value,
                                  }));
                                }}
                                className={`rounded border px-2 py-1 text-[11px] ${
                                  selected
                                    ? "border-sky-500/60 bg-sky-500/15 text-sky-300"
                                    : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
                                }`}
                              >
                                {preset.label.split(" ")[0]}
                              </button>
                            );
                          })}
                          <button
                            type="button"
                            disabled={uploading}
                            onClick={() => setCustomDelimiter(true)}
                            className={`rounded border px-2 py-1 text-[11px] ${
                              customDelimiter
                                ? "border-sky-500/60 bg-sky-500/15 text-sky-300"
                                : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
                            }`}
                          >
                            Other
                          </button>
                        </div>
                        {customDelimiter && (
                          <input
                            type="text"
                            maxLength={2}
                            value={csvOptions.fieldDelimiter}
                            onChange={(e) =>
                              setCsvOptions((prev) => ({
                                ...prev,
                                fieldDelimiter: e.target.value || ",",
                              }))
                            }
                            placeholder=","
                            className="mt-1.5 w-20 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono-code text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
                          />
                        )}
                      </div>

                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                          Header & Skip Rows
                        </label>
                        <label className="flex items-center gap-2 text-[11px] text-zinc-200">
                          <input
                            type="checkbox"
                            disabled={uploading}
                            checked={csvOptions.skipLeadingRows > 0}
                            onChange={(e) =>
                              setCsvOptions((prev) => ({
                                ...prev,
                                skipLeadingRows: e.target.checked ? 1 : 0,
                              }))
                            }
                            className="rounded border-zinc-700 bg-zinc-900 accent-sky-500"
                          />
                          <span>First row is header</span>
                        </label>
                        <div className="mt-1.5 flex items-center gap-2 text-[11px] text-zinc-400">
                          <span>Skip rows:</span>
                          <input
                            type="number"
                            min={0}
                            max={1000}
                            disabled={uploading}
                            value={csvOptions.skipLeadingRows}
                            onChange={(e) =>
                              setCsvOptions((prev) => ({
                                ...prev,
                                skipLeadingRows: Math.max(
                                  0,
                                  Number.parseInt(e.target.value, 10) || 0
                                ),
                              }))
                            }
                            className="w-16 rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                          Quote Character
                        </label>
                        <select
                          disabled={uploading}
                          value={csvOptions.quote}
                          onChange={(e) =>
                            setCsvOptions((prev) => ({
                              ...prev,
                              quote: e.target.value,
                            }))
                          }
                          className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1.5 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
                        >
                          <option value={'"'}>Double quote (&quot;)</option>
                          <option value={"'"}>Single quote (&apos;)</option>
                          <option value="">None (unquoted)</option>
                        </select>
                      </div>
                    </div>

                    <div>
                      <button
                        type="button"
                        onClick={() => setAdvancedCsvOpen((v) => !v)}
                        className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200"
                      >
                        {advancedCsvOpen ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                        <span>Advanced CSV Options</span>
                      </button>

                      {advancedCsvOpen && (
                        <div className="mt-2 grid grid-cols-1 gap-3 rounded-md border border-zinc-800 bg-zinc-950/70 p-2.5 sm:grid-cols-3">
                          <label className="flex items-center gap-2 text-[11px] text-zinc-300">
                            <input
                              type="checkbox"
                              disabled={uploading}
                              checked={csvOptions.allowQuotedNewlines}
                              onChange={(e) =>
                                setCsvOptions((prev) => ({
                                  ...prev,
                                  allowQuotedNewlines: e.target.checked,
                                }))
                              }
                              className="rounded border-zinc-700 accent-sky-500"
                            />
                            <span>Allow quoted newlines</span>
                          </label>
                          <label className="flex items-center gap-2 text-[11px] text-zinc-300">
                            <input
                              type="checkbox"
                              disabled={uploading}
                              checked={csvOptions.allowJaggedRows}
                              onChange={(e) =>
                                setCsvOptions((prev) => ({
                                  ...prev,
                                  allowJaggedRows: e.target.checked,
                                }))
                              }
                              className="rounded border-zinc-700 accent-sky-500"
                            />
                            <span>Allow jagged rows</span>
                          </label>
                          <div className="flex items-center gap-2 text-[11px] text-zinc-400">
                            <span>Max bad records:</span>
                            <input
                              type="number"
                              min={0}
                              max={100000}
                              disabled={uploading}
                              value={csvOptions.maxBadRecords}
                              onChange={(e) =>
                                setCsvOptions((prev) => ({
                                  ...prev,
                                  maxBadRecords: Math.max(
                                    0,
                                    Number.parseInt(e.target.value, 10) || 0
                                  ),
                                }))
                              }
                              className="w-20 rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {preview?.detectedFormat === "excel" && (
                  <div className="space-y-2 border-t border-zinc-800/80 pt-2.5">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                          Worksheet
                        </label>
                        <select
                          disabled={uploading || preview.sheetNames.length === 0}
                          value={sheetName}
                          onChange={(e) => handleSheetChange(e.target.value)}
                          className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
                        >
                          {preview.sheetNames.map((name) => (
                            <option key={name} value={name}>
                              {name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="flex flex-col justify-end pb-1">
                        <label className="flex items-center gap-2 text-[11px] text-zinc-200">
                          <input
                            type="checkbox"
                            disabled={uploading}
                            checked={excelHasHeader}
                            onChange={(e) =>
                              handleExcelHeaderToggle(e.target.checked)
                            }
                            className="rounded border-zinc-700 accent-sky-500"
                          />
                          <span>First row contains column headers</span>
                        </label>
                      </div>
                    </div>
                    <div className="text-[11px] text-zinc-500">
                      Selected worksheet is converted locally to a UTF-8 CSV stream with ISO-8601 dates and uploaded with BigQuery auto-detected schema.
                    </div>
                  </div>
                )}

                {preview?.detectedFormat === "parquet" && (
                  <div className="border-t border-zinc-800/80 pt-2 text-[11px] text-zinc-400">
                    Apache Parquet files carry their own embedded schema and column types, so BigQuery loads them natively without delimiter configuration.
                  </div>
                )}

                {/* Read-only 5-row Preview */}
                {preview && preview.headers.length > 0 && (
                  <div className="space-y-1.5 border-t border-zinc-800/80 pt-2.5">
                    <div className="flex items-center justify-between text-[11px] text-zinc-400">
                      <span>
                        Sample Preview ({preview.headers.length} column
                        {preview.headers.length === 1 ? "" : "s"}
                        {preview.previewRows.length > 0
                          ? `, showing first ${preview.previewRows.length} row${preview.previewRows.length === 1 ? "" : "s"}`
                          : ""}
                        )
                      </span>
                    </div>
                    <div className="max-h-40 overflow-auto rounded-md border border-zinc-800 bg-zinc-950">
                      <table className="w-full border-collapse text-left text-[11px]">
                        <thead className="sticky top-0 bg-zinc-900 text-zinc-300">
                          <tr>
                            {preview.headers.map((h, i) => (
                              <th
                                key={`${i}-${h}`}
                                className="border-b border-r border-zinc-800 px-2 py-1 font-medium whitespace-nowrap last:border-r-0"
                              >
                                {h || `col_${i + 1}`}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {preview.previewRows.length === 0 ? (
                            <tr>
                              <td
                                colSpan={preview.headers.length}
                                className="px-2 py-2 text-center text-zinc-500"
                              >
                                No sample data rows found.
                              </td>
                            </tr>
                          ) : (
                            preview.previewRows.map((row, rIdx) => (
                              <tr
                                key={rIdx}
                                className="border-b border-zinc-900 last:border-b-0 odd:bg-zinc-950 even:bg-zinc-900/30"
                              >
                                {preview.headers.map((_, cIdx) => (
                                  <td
                                    key={cIdx}
                                    className="max-w-[200px] truncate border-r border-zinc-900 px-2 py-1 font-mono-code text-zinc-300 last:border-r-0"
                                    title={row[cIdx] ?? ""}
                                  >
                                    {row[cIdx] ?? ""}
                                  </td>
                                ))}
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                    {preview.note && (
                      <div className="text-[11px] text-zinc-500">
                        {preview.note}
                      </div>
                    )}
                  </div>
                )}

                {preview && preview.headers.length === 0 && preview.note && (
                  <div className="rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-[11px] text-zinc-400">
                    {preview.note}
                  </div>
                )}
              </div>

              {/* 2. Destination Configuration */}
              <div className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900/40 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
                    2. Destination Table
                  </div>

                  {/* Destination Kind Toggle */}
                  <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950 p-0.5">
                    <button
                      type="button"
                      disabled={uploading}
                      onClick={() => setDestinationKind("session_temp")}
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                        destinationKind === "session_temp"
                          ? "bg-amber-500/20 text-amber-300"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      <Layers className="h-3.5 w-3.5" />
                      <span>Session Temp (_SESSION)</span>
                    </button>
                    <button
                      type="button"
                      disabled={uploading}
                      onClick={() => setDestinationKind("permanent")}
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                        destinationKind === "permanent"
                          ? "bg-sky-500/20 text-sky-300"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      <Database className="h-3.5 w-3.5" />
                      <span>Permanent Table</span>
                    </button>
                  </div>
                </div>

                {destinationKind === "session_temp" ? (
                  <div className="space-y-3">
                    {activeSessionId ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-200">
                        <div>
                          <span className="font-semibold">
                            Active Session Attached
                          </span>{" "}
                          <span className="text-emerald-300/80">
                            (Location locked to {activeSessionLocation || "US"})
                          </span>
                        </div>
                        <span className="font-mono-code text-[10px] text-emerald-300/80">
                          ID ...{activeSessionId.slice(-10)}
                        </span>
                      </div>
                    ) : (
                      <div className="rounded-md border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                        No BigQuery session is active yet. BetterQuery will automatically start a session via a 0-byte query in the selected location and attach it to your workspace.
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                          Temporary Table Name
                        </label>
                        <div className="flex items-center overflow-hidden rounded-md border border-zinc-800 bg-zinc-950 focus-within:border-sky-500">
                          <span className="border-r border-zinc-800 bg-zinc-900 px-2.5 py-1.5 font-mono-code text-[11px] text-amber-300">
                            _SESSION.
                          </span>
                          <input
                            type="text"
                            disabled={uploading}
                            value={tableId}
                            onChange={(e) => {
                              tableLockedByPresetRef.current = true;
                              setTableId(e.target.value);
                            }}
                            placeholder="my_uploaded_data"
                            className="min-w-0 flex-1 bg-transparent px-2.5 py-1.5 font-mono-code text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                          Session Location
                        </label>
                        <select
                          disabled={uploading || Boolean(activeSessionId)}
                          value={activeSessionLocation || location}
                          onChange={(e) => setLocation(e.target.value)}
                          className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none disabled:opacity-60"
                        >
                          {LOCATION_OPTIONS.map((loc) => (
                            <option key={loc} value={loc}>
                              {loc}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      {/* Project */}
                      <div>
                        <div className="mb-1 flex items-center justify-between">
                          <label className="text-[11px] font-medium text-zinc-400">
                            Project
                          </label>
                          {projectOptions.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setManualProject((v) => !v)}
                              className="text-[10px] text-sky-400 hover:underline"
                            >
                              {manualProject ? "Choose from list" : "Enter ID"}
                            </button>
                          )}
                        </div>
                        {!manualProject && projectOptions.length > 0 ? (
                          <select
                            disabled={uploading}
                            value={projectId}
                            onChange={(e) => {
                              setProjectId(e.target.value);
                              setDatasetId("");
                            }}
                            className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono-code text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
                          >
                            {!projectOptions.includes(projectId) && projectId && (
                              <option value={projectId}>{projectId}</option>
                            )}
                            {projectOptions.map((pid) => (
                              <option key={pid} value={pid}>
                                {pid}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type="text"
                            disabled={uploading}
                            value={projectId}
                            onChange={(e) => setProjectId(e.target.value)}
                            placeholder="my-gcp-project"
                            className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono-code text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
                          />
                        )}
                      </div>

                      {/* Dataset */}
                      <div>
                        <div className="mb-1 flex items-center justify-between">
                          <label className="text-[11px] font-medium text-zinc-400">
                            Dataset
                          </label>
                          {datasets.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setManualDataset((v) => !v)}
                              className="text-[10px] text-sky-400 hover:underline"
                            >
                              {manualDataset ? "Choose cached" : "Type ID"}
                            </button>
                          )}
                        </div>
                        {!manualDataset && datasets.length > 0 ? (
                          <select
                            disabled={uploading || loadingDatasets}
                            value={datasetId}
                            onChange={(e) => setDatasetId(e.target.value)}
                            className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono-code text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
                          >
                            {!datasetNamesMatchList && datasetId.trim() && (
                              <option value={datasetId}>{datasetId}</option>
                            )}
                            {datasets.map((ds) => (
                              <option key={ds.datasetId} value={ds.datasetId}>
                                {ds.datasetId}
                                {ds.location ? ` (${ds.location})` : ""}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type="text"
                            disabled={uploading}
                            value={datasetId}
                            onChange={(e) => setDatasetId(e.target.value)}
                            placeholder={
                              loadingDatasets ? "Loading..." : "dataset_id"
                            }
                            className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono-code text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
                          />
                        )}
                      </div>

                      {/* Table */}
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                          Table Name
                        </label>
                        <div className="flex items-center overflow-hidden rounded-md border border-zinc-800 bg-zinc-950 focus-within:border-sky-500">
                          <Table2 className="ml-2 h-3.5 w-3.5 shrink-0 text-zinc-500" />
                          <input
                            type="text"
                            disabled={uploading}
                            value={tableId}
                            onChange={(e) => {
                              tableLockedByPresetRef.current = true;
                              setTableId(e.target.value);
                            }}
                            placeholder="my_table"
                            className="min-w-0 flex-1 bg-transparent px-2 py-1.5 font-mono-code text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Write Disposition */}
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                    Write Disposition
                  </label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {(
                      [
                        {
                          value: "WRITE_TRUNCATE",
                          title: "Overwrite Table",
                          desc: "Create or replace contents",
                        },
                        {
                          value: "WRITE_APPEND",
                          title: "Append Rows",
                          desc: "Create or append to existing",
                        },
                        {
                          value: "WRITE_EMPTY",
                          title: "Create Only",
                          desc: "Fail if table is non-empty",
                        },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={uploading}
                        onClick={() => setWriteDisposition(opt.value)}
                        className={`rounded-md border px-2.5 py-1.5 text-left transition ${
                          writeDisposition === opt.value
                            ? "border-sky-500/60 bg-sky-500/15 text-zinc-100"
                            : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        <div className="text-[11px] font-medium">
                          {opt.title}
                        </div>
                        <div className="text-[10px] text-zinc-500">
                          {opt.desc}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Upload Progress */}
              {uploading && progress && (
                <div className="space-y-2 rounded-lg border border-sky-500/30 bg-sky-500/10 p-3">
                  <div className="flex items-center justify-between gap-2 text-xs text-sky-200">
                    <div className="flex items-center gap-2">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                      <span>{progress.message}</span>
                    </div>
                    {progressPct !== null && (
                      <span className="font-mono-code text-[11px] tabular-nums">
                        {progressPct}% ({formatBytes(progress.bytesUploaded)} /{" "}
                        {formatBytes(progress.totalBytes)})
                      </span>
                    )}
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-900">
                    <div
                      className={`h-full rounded-full bg-sky-400 transition-all ${
                        progress.phase !== "uploading" ? "animate-pulse" : ""
                      }`}
                      style={{
                        width:
                          progress.phase === "uploading" && progressPct !== null
                            ? `${Math.max(4, progressPct)}%`
                            : "100%",
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Upload Error */}
              {uploadError && (
                <div className="flex items-start gap-2 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                  <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                    {uploadError}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        {!result && (
          <div className="flex items-center justify-between gap-2 border-t border-zinc-800 px-4 py-3">
            <div className="truncate font-mono-code text-[11px] text-zinc-500">
              {destinationKind === "session_temp"
                ? tableId.trim()
                  ? `Target: _SESSION.${tableId.trim()}`
                  : "Target: _SESSION.<table_name>"
                : projectId.trim() && datasetId.trim() && tableId.trim()
                  ? `Target: \`${projectId.trim()}.${datasetId.trim()}.${tableId.trim()}\``
                  : "Target: <project>.<dataset>.<table>"}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {uploading ? (
                <button
                  type="button"
                  onClick={() => void handleCancelUpload()}
                  className="rounded-md border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/25"
                >
                  Cancel Upload
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    className="rounded-md border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    disabled={!canUpload}
                    onClick={() => void handleUpload()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>Upload to BigQuery</span>
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
