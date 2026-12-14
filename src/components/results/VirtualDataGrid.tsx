import {
  type ColumnDef,
  type ColumnSizingState,
  flexRender,
  getCoreRowModel,
  useReactTable,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Columns3,
  Copy,
  CopyPlus,
  Download,
  Eye,
  FileJson,
  FileSpreadsheet,
  FileText,
  Filter,
  FilterX,
  FoldHorizontal,
  Rows3,
  Sigma,
  Table2,
  TerminalSquare,
  UnfoldHorizontal,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  formatCellValueAsSqlLiteral,
  formatCellValueForClipboard,
} from "../../lib/context-menu-utils";
import {
  applyGridNavigationKey,
  type CellCoord,
  computeSelectionBounds,
  selectAllCells,
  selectRowRange,
} from "../../lib/grid-selection";
import {
  formatFilterLiteralForValue,
  formatSelectionAsMarkdown,
  formatSelectionAsTsv,
} from "../../lib/grid-tools";
import {
  buildProjectedColumnTree,
  collapseRecordKeyAndDescendants,
  collectAllExpandableKeys,
  computeDefaultColumnWidth,
  computeMaxSampledValueWidth,
  extractCellValue,
  formatColumnTypeLabel,
  hasAnyExpandableRecord,
  isDescendantColumnKey,
  type ProjectedColumnNode,
  type ProjectedGroupColumn,
  type ProjectedLeafColumn,
} from "../../lib/result-columns";
import { exportLoadedResult, type ExportFormat } from "../../lib/result-export";
import { normalizeIpcError, tauriApi } from "../../lib/tauri-api";
import { useToastStore } from "../../store/useToastStore";
import type {
  ColumnFilter,
  ColumnProjection,
  IndexedRow,
  QueryExecutionResult,
  SelectionStatsResponse,
  SortDirection,
} from "../../types/ipc";
import { ContextMenu, type ContextMenuState } from "../ui/ContextMenu";
import { CellValueRenderer, isComplexValue } from "./CellValueRenderer";
import { CopyColumnsPopover } from "./CopyColumnsPopover";
import { type InspectedCell, NestedValueDrawer } from "./NestedValueDrawer";
import { MAX_RECORD_VIEW_ROWS, RecordViewPanel } from "./RecordViewPanel";
import { SelectionStatsDrawer } from "./SelectionStatsDrawer";

const BLOCK_SIZE = 200;
const MAX_CACHED_BLOCKS = 20;
const ROW_HEIGHT = 30;
const ROW_GUTTER_WIDTH = 56;
const COPY_CHUNK_SIZE = 2000;
const MAX_CLIPBOARD_COPY_ROWS = 50_000;

export interface GridStatusInfo {
  visibleRowCount: number;
  activeFilterCount: number;
  selectedRows: number;
  selectedCols: number;
}

interface VirtualDataGridProps {
  result: QueryExecutionResult;
  onStatusChange?: (status: GridStatusInfo) => void;
  onRegisterCopyMarkdown?: (fn: (() => Promise<void>) | null) => void;
}

interface SortTarget {
  key: string;
  colIdx: number;
  fieldPath: string[];
}

function sameFieldPath(a?: string[], b?: string[]): boolean {
  const pa = a ?? [];
  const pb = b ?? [];
  return pa.length === pb.length && pa.every((seg, i) => seg === pb[i]);
}

export function VirtualDataGrid({
  result,
  onStatusChange,
  onRegisterCopyMarkdown,
}: VirtualDataGridProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const blocksRef = useRef<Map<number, IndexedRow[]>>(new Map());
  const inFlightBlocksRef = useRef<Set<number>>(new Set());
  const isDraggingRef = useRef(false);
  const fetchGenRef = useRef(0);
  const statsGenRef = useRef(0);
  const filterInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const [cacheVersion, setCacheVersion] = useState(0);
  const [sortTarget, setSortTarget] = useState<SortTarget | null>(null);
  const [sortDir, setSortDir] = useState<SortDirection | null>(null);
  const [expandedRecordKeys, setExpandedRecordKeys] = useState<Set<string>>(
    () => new Set()
  );
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>({});
  const [anchorCell, setAnchorCell] = useState<CellCoord | null>(null);
  const [focusCell, setFocusCell] = useState<CellCoord | null>(null);
  const [inspectedCell, setInspectedCell] = useState<InspectedCell | null>(null);
  const [copiedMode, setCopiedMode] = useState<string | null>(null);
  const [isFetchingWindow, setIsFetchingWindow] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  // Local column filtering (keyed by ProjectedLeafColumn.key)
  const [showFilters, setShowFilters] = useState(false);
  const [filterDrafts, setFilterDrafts] = useState<Record<string, string>>({});
  const [appliedFilters, setAppliedFilters] = useState<ColumnFilter[]>([]);
  const [visibleRowCount, setVisibleRowCount] = useState(result.loadedRows);

  // Copy column names popover
  const [copyColumnsOpen, setCopyColumnsOpen] = useState(false);

  // Pivoted Record View (toggled via Tab)
  const [recordViewOpen, setRecordViewOpen] = useState(false);
  const [recordViewRows, setRecordViewRows] = useState<IndexedRow[]>([]);
  const [recordViewLoading, setRecordViewLoading] = useState(false);

  // Pop-out Selection Calculations drawer
  const [statsOpen, setStatsOpen] = useState(false);
  const [selectionStats, setSelectionStats] =
    useState<SelectionStatsResponse | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);
  const [statsError, setStatsError] = useState<string | null>(null);

  const { showToast } = useToastStore();

  const { tree: projectedTree, leaves: leafColumns } = useMemo(
    () => buildProjectedColumnTree(result.schema, expandedRecordKeys),
    [expandedRecordKeys, result.schema]
  );

  const hasExpandableRecords = useMemo(
    () => hasAnyExpandableRecord(result.schema),
    [result.schema]
  );

  const allExpandableKeys = useMemo(
    () => collectAllExpandableKeys(result.schema),
    [result.schema]
  );

  const leafByKey = useMemo(() => {
    const map = new Map<string, ProjectedLeafColumn>();
    for (const leaf of leafColumns) {
      map.set(leaf.key, leaf);
    }
    return map;
  }, [leafColumns]);

  const sortCol = sortTarget?.colIdx ?? null;
  const sortFieldPath = useMemo(
    () => sortTarget?.fieldPath ?? [],
    [sortTarget]
  );

  // Debounce column filter drafts before querying Rust ResultStore
  useEffect(() => {
    const nextFilters: ColumnFilter[] = Object.entries(filterDrafts)
      .flatMap(([key, q]) => {
        if (q.trim().length === 0) return [];
        const leaf = leafByKey.get(key);
        if (!leaf) return [];
        return [
          {
            colIdx: leaf.rootColIdx,
            fieldPath: leaf.fieldPath,
            query: q,
          },
        ];
      })
      .sort((a, b) => {
        if (a.colIdx !== b.colIdx) return a.colIdx - b.colIdx;
        return (a.fieldPath ?? [])
          .join(".")
          .localeCompare((b.fieldPath ?? []).join("."));
      });

    if (
      nextFilters.length === appliedFilters.length &&
      nextFilters.every(
        (f, idx) =>
          f.colIdx === appliedFilters[idx]?.colIdx &&
          sameFieldPath(f.fieldPath, appliedFilters[idx]?.fieldPath) &&
          f.query === appliedFilters[idx]?.query
      )
    ) {
      return;
    }

    const timer = window.setTimeout(() => {
      setAppliedFilters(nextFilters);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [appliedFilters, filterDrafts, leafByKey]);

  const clearAllFilters = useCallback(() => {
    setFilterDrafts({});
    setAppliedFilters([]);
  }, []);

  const openInspectorCell = useCallback((cell: InspectedCell) => {
    setStatsOpen(false);
    setInspectedCell(cell);
  }, []);

  // Reset per-result UI state when switching or running a query
  useEffect(() => {
    setSortTarget(null);
    setSortDir(null);
    setExpandedRecordKeys(new Set());
    setColumnSizing({});
    setShowFilters(false);
    setFilterDrafts({});
    setAppliedFilters([]);
    setVisibleRowCount(result.loadedRows);
    setRecordViewOpen(false);
    setRecordViewRows([]);
    setSelectionStats(null);
    setStatsError(null);
  }, [result.resultId, result.loadedRows]);

  // Reset block cache whenever resultId, rows, sort, or appliedFilters change
  useEffect(() => {
    const gen = ++fetchGenRef.current;
    blocksRef.current.clear();
    inFlightBlocksRef.current.clear();
    setAnchorCell(null);
    setFocusCell(null);
    setInspectedCell(null);

    if (
      sortCol === null &&
      sortDir === null &&
      appliedFilters.length === 0
    ) {
      setIsFetchingWindow(false);
      if (result.rows.length > 0) {
        const initialRows: IndexedRow[] = result.rows.map((values, idx) => ({
          rowIndex: idx,
          values,
        }));
        blocksRef.current.set(0, initialRows);
      }
      setVisibleRowCount(result.loadedRows);
      setCacheVersion((v) => v + 1);
      return;
    }

    setIsFetchingWindow(true);
    void tauriApi
      .resultsFetchWindow({
        resultId: result.resultId,
        offset: 0,
        limit: BLOCK_SIZE,
        sortCol,
        sortFieldPath,
        sortDir,
        filters: appliedFilters,
      })
      .then((resp) => {
        if (fetchGenRef.current !== gen) return;
        blocksRef.current.set(0, resp.rows);
        setVisibleRowCount(resp.filteredRows);
        setCacheVersion((v) => v + 1);
      })
      .catch(() => {})
      .finally(() => {
        if (fetchGenRef.current === gen) {
          setIsFetchingWindow(false);
        }
      });
  }, [
    appliedFilters,
    result.loadedRows,
    result.resultId,
    result.rows,
    sortCol,
    sortDir,
    sortFieldPath,
  ]);

  useEffect(() => {
    const stopDrag = () => {
      isDraggingRef.current = false;
    };
    window.addEventListener("mouseup", stopDrag);
    return () => window.removeEventListener("mouseup", stopDrag);
  }, []);

  const ensureBlock = useCallback(
    (blockIdx: number) => {
      if (blockIdx < 0 || blockIdx * BLOCK_SIZE >= visibleRowCount) return;
      if (
        blocksRef.current.has(blockIdx) ||
        inFlightBlocksRef.current.has(blockIdx)
      ) {
        return;
      }

      inFlightBlocksRef.current.add(blockIdx);
      const gen = fetchGenRef.current;
      const targetResultId = result.resultId;
      const targetSortCol = sortCol;
      const targetSortFieldPath = sortFieldPath;
      const targetSortDir = sortDir;
      const targetFilters = appliedFilters;

      void tauriApi
        .resultsFetchWindow({
          resultId: targetResultId,
          offset: blockIdx * BLOCK_SIZE,
          limit: BLOCK_SIZE,
          sortCol: targetSortCol,
          sortFieldPath: targetSortFieldPath,
          sortDir: targetSortDir,
          filters: targetFilters,
        })
        .then((resp) => {
          if (fetchGenRef.current !== gen) return;
          // LRU trim
          if (blocksRef.current.size >= MAX_CACHED_BLOCKS) {
            const oldestKey = blocksRef.current.keys().next().value;
            if (oldestKey !== undefined) {
              blocksRef.current.delete(oldestKey);
            }
          }
          blocksRef.current.set(blockIdx, resp.rows);
          setVisibleRowCount(resp.filteredRows);
          setCacheVersion((v) => v + 1);
        })
        .catch(() => {})
        .finally(() => {
          inFlightBlocksRef.current.delete(blockIdx);
        });
    },
    [appliedFilters, result.resultId, sortCol, sortDir, sortFieldPath, visibleRowCount]
  );

  const getRowAt = useCallback(
    (virtualIdx: number): IndexedRow | undefined => {
      const blockIdx = Math.floor(virtualIdx / BLOCK_SIZE);
      const block = blocksRef.current.get(blockIdx);
      if (!block) {
        ensureBlock(blockIdx);
        return undefined;
      }
      return block[virtualIdx % BLOCK_SIZE];
    },
    [ensureBlock]
  );

  const rowVirtualizer = useVirtualizer({
    count: visibleRowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 20,
  });

  const virtualItems = rowVirtualizer.getVirtualItems();

  // Prefetch visible blocks
  useEffect(() => {
    if (virtualItems.length === 0) return;
    const firstBlock = Math.floor(virtualItems[0].index / BLOCK_SIZE);
    const lastBlock = Math.floor(
      virtualItems[virtualItems.length - 1].index / BLOCK_SIZE
    );
    for (let b = firstBlock; b <= lastBlock; b++) {
      ensureBlock(b);
    }
  }, [virtualItems, ensureBlock, cacheVersion]);

  const handleHeaderSort = useCallback(
    (leaf: ProjectedLeafColumn) => {
      if (sortTarget?.key !== leaf.key) {
        setSortTarget({
          key: leaf.key,
          colIdx: leaf.rootColIdx,
          fieldPath: leaf.fieldPath,
        });
        setSortDir("asc");
      } else if (sortDir === "asc") {
        setSortDir("desc");
      } else {
        setSortTarget(null);
        setSortDir(null);
      }
    },
    [sortDir, sortTarget?.key]
  );

  const expandRecord = useCallback((key: string) => {
    setExpandedRecordKeys((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    setSortTarget((prev) => (prev?.key === key ? null : prev));
    setSortDir((prevDir) => (sortTarget?.key === key ? null : prevDir));
    setFilterDrafts((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setAnchorCell(null);
    setFocusCell(null);
  }, [sortTarget?.key]);

  const collapseRecord = useCallback((key: string) => {
    setExpandedRecordKeys((prev) => collapseRecordKeyAndDescendants(prev, key));
    if (sortTarget && isDescendantColumnKey(sortTarget.key, key)) {
      setSortTarget(null);
      setSortDir(null);
    }
    setFilterDrafts((prev) => {
      let changed = false;
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (isDescendantColumnKey(k, key)) {
          changed = true;
        } else {
          next[k] = v;
        }
      }
      return changed ? next : prev;
    });
    setAnchorCell(null);
    setFocusCell(null);
  }, [sortTarget]);

  const allRecordsExpanded =
    allExpandableKeys.length > 0 &&
    allExpandableKeys.every((k) => expandedRecordKeys.has(k));

  const expandAllRecords = useCallback(() => {
    setExpandedRecordKeys(new Set(allExpandableKeys));
    setSortTarget(null);
    setSortDir(null);
    setFilterDrafts({});
    setAnchorCell(null);
    setFocusCell(null);
  }, [allExpandableKeys]);

  const collapseAllRecords = useCallback(() => {
    setExpandedRecordKeys(new Set());
    setSortTarget(null);
    setSortDir(null);
    setFilterDrafts({});
    setAnchorCell(null);
    setFocusCell(null);
  }, []);

  const columns = useMemo<ColumnDef<number>[]>(() => {
    const toColDef = (node: ProjectedColumnNode): ColumnDef<number> => {
      if (node.kind === "group") {
        return {
          id: `grp_${node.key}`,
          meta: { kind: "group", node },
          header: () => (
            <div className="flex items-center justify-between gap-1.5 select-none">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  collapseRecord(node.key);
                }}
                title={`Collapse ${node.fullPathName} back into single RECORD column`}
                className="flex min-w-0 items-center gap-1 rounded px-1 py-0.5 text-left text-violet-200 transition hover:bg-violet-500/20"
              >
                <ChevronDown className="h-3 w-3 shrink-0 text-violet-300" />
                <span className="truncate font-medium">{node.name}</span>
                <span className="shrink-0 rounded bg-violet-500/20 px-1 py-0.2 text-[9px] font-normal text-violet-300">
                  STRUCT{`{${node.fieldCount}}`}
                </span>
              </button>
            </div>
          ),
          columns: node.children.map(toColDef),
        };
      }

      const leaf = node;
      const badgeLabel = formatColumnTypeLabel(leaf.schema, leaf.expandable);
      const valueWidth = computeMaxSampledValueWidth(
        result.rows,
        leaf.rootColIdx,
        leaf.fieldPath,
        leaf.schema
      );
      const defaultSize = computeDefaultColumnWidth(
        leaf.displayName,
        badgeLabel,
        { expandable: leaf.expandable, valueWidth }
      );

      return {
        id: leaf.key,
        meta: { kind: "leaf", leaf },
        header: () => (
          <div
            onClick={() => handleHeaderSort(leaf)}
            title={`${leaf.fullPathName} · ${badgeLabel}`}
            className="flex cursor-pointer items-center justify-between gap-1 select-none"
          >
            <div className="flex min-w-0 flex-col">
              <div className="flex min-w-0 items-center gap-1">
                {leaf.expandable && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      expandRecord(leaf.key);
                    }}
                    title={`Expand ${leaf.fullPathName} fields into columns`}
                    className="shrink-0 rounded p-0.5 text-violet-300 transition hover:bg-violet-500/25 hover:text-violet-100"
                  >
                    <ChevronRight className="h-3 w-3" />
                  </button>
                )}
                <span className="truncate font-medium leading-tight text-zinc-100">
                  {leaf.displayName}
                </span>
              </div>
              <span
                className={`truncate font-mono-code text-[10px] font-normal leading-tight ${
                  leaf.expandable
                    ? "pl-5 text-violet-400/90"
                    : leaf.schema.mode.toUpperCase() === "REPEATED"
                      ? "text-sky-400/80"
                      : "text-zinc-500"
                }`}
              >
                {badgeLabel}
              </span>
            </div>
            {sortTarget?.key === leaf.key &&
              (sortDir === "asc" ? (
                <ArrowUp className="h-3 w-3 shrink-0 text-sky-400" />
              ) : (
                <ArrowDown className="h-3 w-3 shrink-0 text-sky-400" />
              ))}
          </div>
        ),
        size: defaultSize,
        minSize: 72,
        maxSize: 600,
      };
    };

    return projectedTree.map(toColDef);
  }, [
    collapseRecord,
    expandRecord,
    handleHeaderSort,
    projectedTree,
    result.rows,
    sortDir,
    sortTarget?.key,
  ]);

  // Pass lightweight index array for the visible slice to TanStack Table for column sizing/headers
  const tableData = useMemo(() => virtualItems.map((v) => v.index), [virtualItems]);

  const table = useReactTable({
    data: tableData,
    columns,
    state: { columnSizing },
    onColumnSizingChange: setColumnSizing,
    columnResizeMode: "onChange",
    getCoreRowModel: getCoreRowModel(),
  });

  const selectionBounds = useMemo(
    () => computeSelectionBounds(anchorCell, focusCell),
    [anchorCell, focusCell]
  );

  useEffect(() => {
    if (!onStatusChange) return;
    onStatusChange({
      visibleRowCount,
      activeFilterCount: appliedFilters.length,
      selectedRows: selectionBounds
        ? selectionBounds.maxRow - selectionBounds.minRow + 1
        : 0,
      selectedCols: selectionBounds
        ? selectionBounds.maxCol - selectionBounds.minCol + 1
        : 0,
    });
  }, [appliedFilters.length, onStatusChange, selectionBounds, visibleRowCount]);

  const selectedColIndices = useMemo(() => {
    if (!selectionBounds) return [];
    const cols: number[] = [];
    for (let c = selectionBounds.minCol; c <= selectionBounds.maxCol; c++) {
      if (leafColumns[c]) cols.push(c);
    }
    return cols;
  }, [leafColumns, selectionBounds]);

  // Fetch rows when Record View is open
  useEffect(() => {
    if (!recordViewOpen) return;
    if (visibleRowCount === 0) {
      setRecordViewRows([]);
      setRecordViewLoading(false);
      return;
    }

    const minRow = selectionBounds
      ? Math.min(selectionBounds.minRow, visibleRowCount - 1)
      : 0;
    const maxRow = selectionBounds
      ? Math.min(selectionBounds.maxRow, visibleRowCount - 1)
      : 0;
    const count = Math.min(MAX_RECORD_VIEW_ROWS, Math.max(1, maxRow - minRow + 1));

    let cancelled = false;
    setRecordViewLoading(true);
    void tauriApi
      .resultsFetchWindow({
        resultId: result.resultId,
        offset: minRow,
        limit: count,
        sortCol,
        sortFieldPath,
        sortDir,
        filters: appliedFilters,
      })
      .then((resp) => {
        if (!cancelled) {
          setRecordViewRows(resp.rows);
        }
      })
      .catch(() => {
        if (!cancelled) setRecordViewRows([]);
      })
      .finally(() => {
        if (!cancelled) setRecordViewLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    appliedFilters,
    recordViewOpen,
    result.resultId,
    selectionBounds,
    sortCol,
    sortDir,
    sortFieldPath,
    visibleRowCount,
  ]);

  // Compute selection statistics in Rust when Calculations panel is open
  useEffect(() => {
    if (!statsOpen) return;
    if (!selectionBounds || visibleRowCount === 0 || leafColumns.length === 0) {
      setSelectionStats(null);
      setStatsError(null);
      setStatsLoading(false);
      return;
    }

    const gen = ++statsGenRef.current;
    setStatsLoading(true);
    setStatsError(null);

    const selectedColsPayload: ColumnProjection[] = [];
    for (
      let c = selectionBounds.minCol;
      c <= Math.min(selectionBounds.maxCol, leafColumns.length - 1);
      c++
    ) {
      const leaf = leafColumns[c];
      if (leaf) {
        selectedColsPayload.push({
          colIdx: leaf.rootColIdx,
          fieldPath: leaf.fieldPath,
          label: leaf.fullPathName,
        });
      }
    }

    const timer = window.setTimeout(() => {
      void tauriApi
        .resultsComputeStats({
          resultId: result.resultId,
          minRow: selectionBounds.minRow,
          maxRow: Math.min(selectionBounds.maxRow, visibleRowCount - 1),
          minCol: selectionBounds.minCol,
          maxCol: selectionBounds.maxCol,
          sortCol,
          sortFieldPath,
          sortDir,
          filters: appliedFilters,
          selectedColumns: selectedColsPayload,
        })
        .then((resp) => {
          if (statsGenRef.current === gen) {
            setSelectionStats(resp);
          }
        })
        .catch((err) => {
          if (statsGenRef.current === gen) {
            setStatsError(normalizeIpcError(err).message);
          }
        })
        .finally(() => {
          if (statsGenRef.current === gen) {
            setStatsLoading(false);
          }
        });
    }, 60);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    appliedFilters,
    leafColumns,
    result.resultId,
    selectionBounds,
    sortCol,
    sortDir,
    sortFieldPath,
    statsOpen,
    visibleRowCount,
  ]);

  const toggleRecordView = useCallback(() => {
    if (recordViewOpen) {
      setRecordViewOpen(false);
      window.requestAnimationFrame(() => {
        scrollRef.current?.focus({ preventScroll: true });
      });
    } else {
      if (!selectionBounds && visibleRowCount > 0 && leafColumns.length > 0) {
        setAnchorCell({ row: 0, col: 0 });
        setFocusCell({ row: 0, col: 0 });
      }
      setRecordViewOpen(true);
    }
  }, [leafColumns.length, recordViewOpen, selectionBounds, visibleRowCount]);

  const toggleStatsPanel = useCallback(() => {
    setStatsOpen((prev) => {
      const next = !prev;
      if (next) {
        setInspectedCell(null);
      }
      return next;
    });
  }, []);

  const copyBounds = useCallback(
    async (
      bounds: {
        minRow: number;
        maxRow: number;
        minCol: number;
        maxCol: number;
      },
      format: "tsv" | "json" | "markdown",
      toastLabel?: string,
      includeHeaders = false
    ) => {
      const { minRow, maxRow, minCol, maxCol } = bounds;
      const requestedRows = maxRow - minRow + 1;
      const targetRows = Math.min(requestedRows, MAX_CLIPBOARD_COPY_ROWS);

      // Fetch in chunks of 2000 rows matching Rust's results_fetch_window cap
      const collectedRows: IndexedRow[] = [];
      let fetched = 0;
      while (fetched < targetRows) {
        const chunkLimit = Math.min(COPY_CHUNK_SIZE, targetRows - fetched);
        const resp = await tauriApi.resultsFetchWindow({
          resultId: result.resultId,
          offset: minRow + fetched,
          limit: chunkLimit,
          sortCol,
          sortFieldPath,
          sortDir,
          filters: appliedFilters,
        });
        if (resp.rows.length === 0) break;
        collectedRows.push(...resp.rows);
        fetched += resp.rows.length;
        if (resp.rows.length < chunkLimit) break;
      }

      const targetLeaves = leafColumns.slice(minCol, maxCol + 1);
      if (format === "tsv" || format === "markdown") {
        const headers = targetLeaves.map((leaf) => leaf.fullPathName);
        const rows = collectedRows.map((r) =>
          targetLeaves.map((leaf) =>
            extractCellValue(r.values, leaf.rootColIdx, leaf.fieldPath)
          )
        );
        const text =
          format === "markdown"
            ? formatSelectionAsMarkdown(headers, rows)
            : formatSelectionAsTsv(headers, rows, includeHeaders);
        await navigator.clipboard.writeText(text);
      } else {
        const objs = collectedRows.map((r) => {
          const out: Record<string, unknown> = {};
          for (const leaf of targetLeaves) {
            const v = extractCellValue(r.values, leaf.rootColIdx, leaf.fieldPath);
            out[leaf.fullPathName] = v === undefined ? null : v;
          }
          return out;
        });
        await navigator.clipboard.writeText(JSON.stringify(objs, null, 2));
      }

      setCopiedMode(format === "tsv" && includeHeaders ? "tsv-headers" : format);
      if (requestedRows > MAX_CLIPBOARD_COPY_ROWS) {
        showToast(
          `Copied first ${MAX_CLIPBOARD_COPY_ROWS.toLocaleString()} rows to clipboard (use Export for all rows)`,
          "info",
          3500
        );
      } else if (toastLabel) {
        showToast(toastLabel, "success");
      }
      window.setTimeout(() => setCopiedMode(null), 1500);
    },
    [
      appliedFilters,
      leafColumns,
      result.resultId,
      showToast,
      sortCol,
      sortDir,
      sortFieldPath,
    ]
  );

  const copySelection = useCallback(
    async (format: "tsv" | "json" | "markdown", includeHeaders = false) => {
      if (!selectionBounds) return;
      const rows = selectionBounds.maxRow - selectionBounds.minRow + 1;
      const cols = selectionBounds.maxCol - selectionBounds.minCol + 1;
      const baseLabel =
        rows === 1 && cols === 1
          ? "Copied cell"
          : `Copied ${rows.toLocaleString()} × ${cols} cells`;
      const label =
        format === "markdown"
          ? `${baseLabel} as Markdown`
          : format === "tsv" && includeHeaders
            ? `${baseLabel} with headers`
            : baseLabel;
      await copyBounds(selectionBounds, format, label, includeHeaders);
    },
    [copyBounds, selectionBounds]
  );

  const copyAllAsMarkdown = useCallback(async () => {
    if (visibleRowCount === 0 || leafColumns.length === 0) {
      showToast("No visible rows to copy as Markdown", "info");
      return;
    }
    await copyBounds(
      {
        minRow: 0,
        maxRow: visibleRowCount - 1,
        minCol: 0,
        maxCol: leafColumns.length - 1,
      },
      "markdown",
      `Copied ${Math.min(visibleRowCount, MAX_CLIPBOARD_COPY_ROWS).toLocaleString()} row(s) as Markdown`
    );
  }, [copyBounds, leafColumns.length, showToast, visibleRowCount]);

  useEffect(() => {
    if (!onRegisterCopyMarkdown) return;
    onRegisterCopyMarkdown(copyAllAsMarkdown);
    return () => onRegisterCopyMarkdown(null);
  }, [copyAllAsMarkdown, onRegisterCopyMarkdown]);

  const handleGridExport = useCallback(
    async (format: ExportFormat) => {
      try {
        const outcome = await exportLoadedResult(
          result.resultId,
          result.jobId,
          format
        );
        if (outcome) {
          showToast(
            `Exported ${outcome.count.toLocaleString()} row(s) to ${format.toUpperCase()}`,
            "success"
          );
        }
      } catch (err) {
        showToast(normalizeIpcError(err).message, "error", 4000);
      }
    },
    [result.jobId, result.resultId, showToast]
  );

  const openGroupHeaderContextMenu = (
    e: React.MouseEvent,
    group: ProjectedGroupColumn
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { kind: "header", id: "hdr-grid-group", label: group.fullPathName },
        {
          kind: "action",
          id: "grp-collapse",
          label: `Collapse ${group.name} RECORD`,
          icon: <FoldHorizontal className="h-3.5 w-3.5 text-violet-300" />,
          onSelect: () => collapseRecord(group.key),
        },
        ...(expandedRecordKeys.size > 0
          ? [
              {
                kind: "action" as const,
                id: "grp-collapse-all",
                label: "Collapse All RECORDs",
                icon: <FoldHorizontal className="h-3.5 w-3.5 text-zinc-400" />,
                onSelect: collapseAllRecords,
              },
            ]
          : []),
        { kind: "separator", id: "sep-grid-grp" },
        {
          kind: "action",
          id: "grp-copy-name",
          label: "Copy Column Name",
          icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
          onSelect: async () => {
            await navigator.clipboard.writeText(group.fullPathName);
            showToast("Copied column name", "success");
          },
        },
        {
          kind: "action",
          id: "grp-insert-name",
          label: "Insert Column Name at Cursor",
          icon: <TerminalSquare className="h-3.5 w-3.5 text-zinc-400" />,
          onSelect: () => {
            window.dispatchEvent(
              new CustomEvent("betterquery:insert-sql", {
                detail: group.fullPathName,
              })
            );
          },
        },
      ],
    });
  };

  const openHeaderContextMenu = (
    e: React.MouseEvent,
    leaf: ProjectedLeafColumn
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { kind: "header", id: "hdr-grid-col", label: leaf.fullPathName },
        ...(leaf.expandable
          ? [
              {
                kind: "action" as const,
                id: "col-expand-record",
                label: "Expand RECORD into Columns",
                icon: <UnfoldHorizontal className="h-3.5 w-3.5 text-violet-300" />,
                onSelect: () => expandRecord(leaf.key),
              },
            ]
          : []),
        ...(leaf.parentGroupKey
          ? [
              {
                kind: "action" as const,
                id: "col-collapse-parent",
                label: `Collapse ${leaf.parentGroupName ?? "RECORD"}`,
                icon: <FoldHorizontal className="h-3.5 w-3.5 text-violet-300" />,
                onSelect: () => collapseRecord(leaf.parentGroupKey!),
              },
            ]
          : []),
        ...(hasExpandableRecords
          ? [
              {
                kind: "action" as const,
                id: "col-toggle-all-records",
                label: allRecordsExpanded
                  ? "Collapse All RECORDs"
                  : "Expand All RECORDs",
                icon: allRecordsExpanded ? (
                  <FoldHorizontal className="h-3.5 w-3.5 text-zinc-400" />
                ) : (
                  <UnfoldHorizontal className="h-3.5 w-3.5 text-zinc-400" />
                ),
                onSelect: allRecordsExpanded
                  ? collapseAllRecords
                  : expandAllRecords,
              },
            ]
          : []),
        ...(leaf.expandable || leaf.parentGroupKey || hasExpandableRecords
          ? [{ kind: "separator" as const, id: "sep-grid-rec" }]
          : []),
        {
          kind: "action",
          id: "col-sort-asc",
          label: "Sort Ascending",
          icon: <ArrowUp className="h-3.5 w-3.5 text-sky-400" />,
          onSelect: () => {
            setSortTarget({
              key: leaf.key,
              colIdx: leaf.rootColIdx,
              fieldPath: leaf.fieldPath,
            });
            setSortDir("asc");
          },
        },
        {
          kind: "action",
          id: "col-sort-desc",
          label: "Sort Descending",
          icon: <ArrowDown className="h-3.5 w-3.5 text-sky-400" />,
          onSelect: () => {
            setSortTarget({
              key: leaf.key,
              colIdx: leaf.rootColIdx,
              fieldPath: leaf.fieldPath,
            });
            setSortDir("desc");
          },
        },
        {
          kind: "action",
          id: "col-sort-clear",
          label: "Clear Sort",
          icon: <X className="h-3.5 w-3.5 text-zinc-400" />,
          disabled: sortTarget === null,
          onSelect: () => {
            setSortTarget(null);
            setSortDir(null);
          },
        },
        {
          kind: "action",
          id: "col-filter",
          label: "Filter Column",
          icon: <Filter className="h-3.5 w-3.5 text-sky-400" />,
          onSelect: () => {
            setRecordViewOpen(false);
            setShowFilters(true);
            window.requestAnimationFrame(() => {
              filterInputRefs.current[leaf.key]?.focus();
            });
          },
        },
        { kind: "separator", id: "sep-grid-col" },
        {
          kind: "action",
          id: "col-copy-name",
          label: "Copy Column Name",
          icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
          onSelect: async () => {
            await navigator.clipboard.writeText(leaf.fullPathName);
            showToast("Copied column name", "success");
          },
        },
        {
          kind: "action",
          id: "col-copy-names-sep",
          label: "Copy Column Names with Separator...",
          icon: <Columns3 className="h-3.5 w-3.5 text-sky-400" />,
          onSelect: () => setCopyColumnsOpen(true),
        },
        {
          kind: "action",
          id: "col-insert-name",
          label: "Insert Column Name at Cursor",
          icon: <TerminalSquare className="h-3.5 w-3.5 text-zinc-400" />,
          onSelect: () => {
            window.dispatchEvent(
              new CustomEvent("betterquery:insert-sql", {
                detail: leaf.fullPathName,
              })
            );
          },
        },
      ],
    });
  };

  const openCellContextMenu = (
    e: React.MouseEvent,
    virtualIdx: number,
    colIdx: number,
    rowData: IndexedRow | undefined
  ) => {
    e.preventDefault();
    e.stopPropagation();

    const leaf = leafColumns[colIdx];
    if (!leaf) return;

    const inSelection =
      selectionBounds !== null &&
      virtualIdx >= selectionBounds.minRow &&
      virtualIdx <= selectionBounds.maxRow &&
      colIdx >= selectionBounds.minCol &&
      colIdx <= selectionBounds.maxCol;

    const effectiveBounds = inSelection
      ? selectionBounds
      : {
          minRow: virtualIdx,
          maxRow: virtualIdx,
          minCol: colIdx,
          maxCol: colIdx,
        };

    if (!inSelection) {
      setAnchorCell({ row: virtualIdx, col: colIdx });
      setFocusCell({ row: virtualIdx, col: colIdx });
    }

    const val = extractCellValue(rowData?.values, leaf.rootColIdx, leaf.fieldPath);

    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          kind: "action",
          id: "cell-copy-val",
          label: "Copy Cell Value",
          icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
          disabled: !rowData,
          onSelect: async () => {
            await navigator.clipboard.writeText(
              formatCellValueForClipboard(val)
            );
            showToast("Copied cell value", "success");
          },
        },
        {
          kind: "action",
          id: "cell-copy-tsv",
          label: "Copy Selection (Values)",
          icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
          shortcut: "Ctrl+C",
          onSelect: () =>
            copyBounds(effectiveBounds, "tsv", "Copied selection", false),
        },
        {
          kind: "action",
          id: "cell-copy-tsv-headers",
          label: "Copy Selection with Headers",
          icon: <CopyPlus className="h-3.5 w-3.5 text-sky-400" />,
          shortcut: "Ctrl+Shift+C",
          onSelect: () =>
            copyBounds(
              effectiveBounds,
              "tsv",
              "Copied selection with headers",
              true
            ),
        },
        {
          kind: "action",
          id: "cell-copy-json",
          label: "Copy Selection as JSON",
          icon: <FileJson className="h-3.5 w-3.5 text-amber-400" />,
          onSelect: () =>
            copyBounds(effectiveBounds, "json", "Copied selection as JSON"),
        },
        {
          kind: "action",
          id: "cell-copy-markdown",
          label: "Copy Selection as Markdown",
          icon: <FileText className="h-3.5 w-3.5 text-sky-400" />,
          onSelect: () =>
            copyBounds(
              effectiveBounds,
              "markdown",
              "Copied selection as Markdown"
            ),
        },
        {
          kind: "action",
          id: "cell-copy-row-json",
          label: "Copy Row as JSON",
          icon: <FileJson className="h-3.5 w-3.5 text-zinc-400" />,
          onSelect: () =>
            copyBounds(
              {
                minRow: virtualIdx,
                maxRow: virtualIdx,
                minCol: 0,
                maxCol: Math.max(0, leafColumns.length - 1),
              },
              "json",
              "Copied row as JSON"
            ),
        },
        {
          kind: "action",
          id: "cell-copy-all-markdown",
          label: "Copy Result Set as Markdown",
          icon: <FileText className="h-3.5 w-3.5 text-emerald-400" />,
          disabled: visibleRowCount === 0,
          onSelect: copyAllAsMarkdown,
        },
        {
          kind: "action",
          id: "cell-copy-col",
          label: "Copy Column Name",
          icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
          onSelect: async () => {
            await navigator.clipboard.writeText(leaf.fullPathName);
            showToast("Copied column name", "success");
          },
        },
        {
          kind: "action",
          id: "cell-copy-cols-sep",
          label: "Copy Column Names with Separator...",
          icon: <Columns3 className="h-3.5 w-3.5 text-sky-400" />,
          onSelect: () => setCopyColumnsOpen(true),
        },
        { kind: "separator", id: "sep-cell-inspect" },
        {
          kind: "action",
          id: "cell-filter-value",
          label: "Filter by This Value",
          icon: <Filter className="h-3.5 w-3.5 text-sky-400" />,
          disabled: !rowData,
          onSelect: () => {
            if (!rowData) return;
            const query = formatFilterLiteralForValue(val);
            setShowFilters(true);
            setFilterDrafts((prev) => ({ ...prev, [leaf.key]: query }));
            setAppliedFilters((prev) => [
              ...prev.filter(
                (f) =>
                  !(
                    f.colIdx === leaf.rootColIdx &&
                    sameFieldPath(f.fieldPath, leaf.fieldPath)
                  )
              ),
              { colIdx: leaf.rootColIdx, fieldPath: leaf.fieldPath, query },
            ]);
          },
        },
        {
          kind: "action",
          id: "cell-record-view",
          label: "Open Row(s) in Record View",
          shortcut: "Tab",
          icon: <Rows3 className="h-3.5 w-3.5 text-sky-400" />,
          disabled: !rowData,
          onSelect: () => {
            setRecordViewOpen(true);
          },
        },
        {
          kind: "action",
          id: "cell-calc-stats",
          label: "Calculate Selection Stats",
          icon: <Sigma className="h-3.5 w-3.5 text-sky-400" />,
          onSelect: () => {
            setInspectedCell(null);
            setStatsOpen(true);
          },
        },
        {
          kind: "action",
          id: "cell-inspect",
          label: "Inspect Value",
          icon: <Eye className="h-3.5 w-3.5 text-sky-400" />,
          disabled: !rowData,
          onSelect: () => {
            if (!rowData) return;
            openInspectorCell({
              rowIndex: rowData.rowIndex,
              columnName: leaf.fullPathName,
              fieldType: leaf.schema.fieldType,
              mode: leaf.schema.mode,
              fields: leaf.schema.fields,
              value: val,
            });
          },
        },
        {
          kind: "action",
          id: "cell-insert-literal",
          label: "Insert Value as SQL Literal",
          icon: <TerminalSquare className="h-3.5 w-3.5 text-zinc-400" />,
          disabled: !rowData,
          onSelect: () => {
            window.dispatchEvent(
              new CustomEvent("betterquery:insert-sql", {
                detail: formatCellValueAsSqlLiteral(val, leaf.schema.fieldType),
              })
            );
          },
        },
        { kind: "separator", id: "sep-cell-export" },
        {
          kind: "action",
          id: "cell-export",
          label: "Export Results",
          icon: <Download className="h-3.5 w-3.5 text-emerald-400" />,
          children: [
            {
              kind: "action",
              id: "cell-export-csv",
              label: "Export to CSV...",
              icon: <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-400" />,
              onSelect: () => handleGridExport("csv"),
            },
            {
              kind: "action",
              id: "cell-export-json",
              label: "Export to JSON...",
              icon: <FileJson className="h-3.5 w-3.5 text-amber-400" />,
              onSelect: () => handleGridExport("json"),
            },
            {
              kind: "action",
              id: "cell-export-ndjson",
              label: "Export to NDJSON...",
              icon: <Download className="h-3.5 w-3.5 text-sky-400" />,
              onSelect: () => handleGridExport("ndjson"),
            },
          ],
        },
      ],
    });
  };

  const scrollCellIntoView = useCallback(
    (coord: CellCoord) => {
      rowVirtualizer.scrollToIndex(coord.row, { align: "auto" });

      const scroller = scrollRef.current;
      const cols = table.getVisibleLeafColumns();
      if (!scroller || coord.col < 0 || coord.col >= cols.length) return;

      let colLeft = ROW_GUTTER_WIDTH;
      for (let i = 0; i < coord.col; i++) {
        colLeft += cols[i].getSize();
      }
      const colRight = colLeft + cols[coord.col].getSize();
      const viewLeft = scroller.scrollLeft;
      const viewRight = viewLeft + scroller.clientWidth;

      if (colLeft < viewLeft + ROW_GUTTER_WIDTH) {
        scroller.scrollLeft = Math.max(0, colLeft - ROW_GUTTER_WIDTH);
      } else if (colRight > viewRight) {
        scroller.scrollLeft = colRight - scroller.clientWidth;
      }
    },
    [rowVirtualizer, table]
  );

  const handleWrapperKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement
    ) {
      return;
    }

    if (
      e.key === "Tab" &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !copyColumnsOpen
    ) {
      e.preventDefault();
      e.stopPropagation();
      toggleRecordView();
    }
  };

  const handleGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement
    ) {
      return;
    }

    const ctrlOrMeta = e.ctrlKey || e.metaKey;
    if (ctrlOrMeta && !e.altKey && e.key.toLowerCase() === "c" && selectionBounds) {
      e.preventDefault();
      void copySelection("tsv", e.shiftKey);
      return;
    }

    const pageRows = Math.max(
      1,
      Math.floor((scrollRef.current?.clientHeight ?? 480) / ROW_HEIGHT) - 2
    );
    const outcome = applyGridNavigationKey(
      { anchor: anchorCell, focus: focusCell },
      { key: e.key, shiftKey: e.shiftKey, ctrlOrMeta },
      visibleRowCount,
      leafColumns.length,
      pageRows
    );

    if (outcome.handled) {
      e.preventDefault();
      e.stopPropagation();
      setAnchorCell(outcome.next.anchor);
      setFocusCell(outcome.next.focus);
      if (outcome.scrollToCell) {
        scrollCellIntoView(outcome.scrollToCell);
      }
    }
  };

  const projectedSchemaForCopy = useMemo(
    () => leafColumns.map((l) => ({ ...l.schema, name: l.fullPathName })),
    [leafColumns]
  );

  if (result.schema.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-zinc-400">
        Query succeeded ({result.statementType ?? "Statement"} returned no tabular rows).
      </div>
    );
  }

  const headerGroups = table.getHeaderGroups();
  const visibleLeafColumns = table.getVisibleLeafColumns();
  const totalTableWidth = ROW_GUTTER_WIDTH + table.getTotalSize();
  const hasMultiCellSelection =
    selectionBounds !== null &&
    (selectionBounds.maxRow > selectionBounds.minRow ||
      selectionBounds.maxCol > selectionBounds.minCol);
  const activeFilterCount = appliedFilters.length;
  const totalSelectedRowsForRecordView = selectionBounds
    ? selectionBounds.maxRow - selectionBounds.minRow + 1
    : visibleRowCount > 0
      ? 1
      : 0;
  const singleRowVirtualIdx =
    selectionBounds && selectionBounds.minRow === selectionBounds.maxRow
      ? selectionBounds.minRow
      : !selectionBounds && visibleRowCount > 0
        ? 0
        : null;

  return (
    <div
      onKeyDown={handleWrapperKeyDown}
      className="flex h-full min-h-0 flex-col"
    >
      <div className="flex min-h-0 flex-1">
        {recordViewOpen ? (
          <RecordViewPanel
            schema={result.schema}
            rows={recordViewRows}
            loading={recordViewLoading}
            totalSelectedRows={totalSelectedRowsForRecordView}
            visibleRowCount={visibleRowCount}
            singleRowVirtualIndex={singleRowVirtualIdx}
            onNavigateSingleRow={(nextRow) => {
              const clamped = Math.max(0, Math.min(visibleRowCount - 1, nextRow));
              setAnchorCell({ row: clamped, col: anchorCell?.col ?? 0 });
              setFocusCell({ row: clamped, col: focusCell?.col ?? 0 });
            }}
            onInspectCell={openInspectorCell}
            onClose={toggleRecordView}
          />
        ) : (
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            {isFetchingWindow && (
              <div
                aria-label="Updating result view"
                className="pointer-events-none absolute top-0 right-0 left-0 z-40 h-0.5 animate-pulse bg-sky-500/80"
              />
            )}
            <div
              ref={scrollRef}
              tabIndex={0}
              onKeyDown={handleGridKeyDown}
              className="min-h-0 flex-1 overflow-auto outline-none"
            >
              <div style={{ width: totalTableWidth, minWidth: "100%" }}>
                {/* Sticky Header (+ grouped parent RECORD rows + optional inline column filters) */}
                <div className="sticky top-0 z-20 border-b border-zinc-800 bg-zinc-900 text-xs shadow-xs">
                  <div className="flex items-stretch">
                    <button
                      type="button"
                      onClick={() => {
                        const next = selectAllCells(
                          visibleRowCount,
                          leafColumns.length
                        );
                        setAnchorCell(next.anchor);
                        setFocusCell(next.focus);
                        scrollRef.current?.focus({ preventScroll: true });
                      }}
                      title="Select entire result set (Ctrl+A)"
                      className="sticky left-0 z-30 flex w-14 shrink-0 items-center justify-end border-r border-zinc-800 bg-zinc-900 px-2 py-2 font-mono-code text-[11px] font-medium text-zinc-500 shadow-[2px_0_4px_-2px_rgba(0,0,0,0.4)] transition hover:bg-zinc-800 hover:text-zinc-200"
                    >
                      #
                    </button>
                  <div className="flex flex-col">
                    {headerGroups.map((hg) => (
                      <div key={hg.id} className="flex">
                        {hg.headers.map((header) => {
                          const meta = header.column.columnDef.meta as
                            | {
                                kind?: "group" | "leaf";
                                node?: ProjectedGroupColumn;
                                leaf?: ProjectedLeafColumn;
                              }
                            | undefined;

                          if (header.isPlaceholder) {
                            return (
                              <div
                                key={header.id}
                                style={{ width: header.getSize() }}
                                className="h-6 shrink-0 border-r border-zinc-800 bg-zinc-900"
                              />
                            );
                          }

                          const isGroup = meta?.kind === "group" && meta.node;

                          return (
                            <div
                              key={header.id}
                              style={{ width: header.getSize() }}
                              onContextMenu={(e) => {
                                if (isGroup && meta.node) {
                                  openGroupHeaderContextMenu(e, meta.node);
                                } else if (meta?.leaf) {
                                  openHeaderContextMenu(e, meta.leaf);
                                }
                              }}
                              className={`relative shrink-0 border-r border-zinc-800 ${
                                isGroup
                                  ? "flex h-6 items-center border-b border-violet-500/30 bg-violet-500/10 px-1.5 text-[11px]"
                                  : "px-2.5 py-1.5"
                              }`}
                            >
                              {flexRender(
                                header.column.columnDef.header,
                                header.getContext()
                              )}
                              {!isGroup && (
                                <div
                                  onMouseDown={header.getResizeHandler()}
                                  onTouchStart={header.getResizeHandler()}
                                  className={`absolute top-0 right-0 h-full w-1.5 cursor-col-resize select-none hover:bg-sky-500/60 ${
                                    header.column.getIsResizing()
                                      ? "bg-sky-500"
                                      : ""
                                  }`}
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </div>

                {showFilters && (
                  <div className="flex border-t border-zinc-800/80 bg-zinc-950/90">
                    <div className="sticky left-0 z-30 flex w-14 shrink-0 items-center justify-end border-r border-zinc-800 bg-zinc-950 px-2 shadow-[2px_0_4px_-2px_rgba(0,0,0,0.4)]">
                      {Object.values(filterDrafts).some((v) => v.trim()) ? (
                        <button
                          type="button"
                          onClick={clearAllFilters}
                          title="Clear all filters"
                          className="rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      ) : (
                        <Filter className="h-3 w-3 text-zinc-600" />
                      )}
                    </div>
                    {visibleLeafColumns.map((tableCol, colIdx) => {
                      const leaf = leafColumns[colIdx];
                      if (!leaf) return null;
                      const val = filterDrafts[leaf.key] ?? "";
                      return (
                        <div
                          key={`flt_${leaf.key}`}
                          style={{ width: tableCol.getSize() }}
                          className="relative flex shrink-0 items-center border-r border-zinc-800 px-1.5 py-1"
                        >
                          <input
                            ref={(el) => {
                              filterInputRefs.current[leaf.key] = el;
                            }}
                            type="text"
                            value={val}
                            onChange={(e) => {
                              const nextVal = e.target.value;
                              setFilterDrafts((prev) => ({
                                ...prev,
                                [leaf.key]: nextVal,
                              }));
                            }}
                            onKeyDown={(e) => {
                              e.stopPropagation();
                              if (e.key === "Escape") {
                                if (val) {
                                  setFilterDrafts((prev) => ({
                                    ...prev,
                                    [leaf.key]: "",
                                  }));
                                } else {
                                  setShowFilters(false);
                                  scrollRef.current?.focus({ preventScroll: true });
                                }
                              }
                            }}
                            placeholder="Filter..."
                            title="Filter syntax: text, =exact, !=not, !exclude, >N, >=N, <N, <=N, null, !null"
                            className="w-full rounded border border-zinc-800 bg-zinc-900 py-0.5 pr-5 pl-1.5 font-mono-code text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
                          />
                          {val && (
                            <button
                              type="button"
                              onClick={() =>
                                setFilterDrafts((prev) => ({
                                  ...prev,
                                  [leaf.key]: "",
                                }))
                              }
                              title="Clear column filter"
                              className="absolute right-2.5 text-zinc-500 hover:text-zinc-200"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Empty state when filters match zero rows */}
              {visibleRowCount === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-zinc-500">
                  <span>
                    {activeFilterCount > 0
                      ? "No rows match the active column filters."
                      : "Query returned 0 rows."}
                  </span>
                  {activeFilterCount > 0 && (
                    <button
                      type="button"
                      onClick={clearAllFilters}
                      className="rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
                    >
                      Clear Filters
                    </button>
                  )}
                </div>
              ) : (
                /* Virtualized Rows */
                <div
                  style={{
                    height: `${rowVirtualizer.getTotalSize()}px`,
                    position: "relative",
                  }}
                >
                  {virtualItems.map((vItem) => {
                    const rowData = getRowAt(vItem.index);
                    const displayIndex = rowData
                      ? rowData.rowIndex + 1
                      : vItem.index + 1;

                    return (
                      <div
                        key={vItem.key}
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          width: "100%",
                          height: `${vItem.size}px`,
                          transform: `translateY(${vItem.start}px)`,
                        }}
                        className="flex border-b border-zinc-900 font-mono-code text-[12px] hover:bg-zinc-900/50"
                      >
                        <div
                          onMouseDown={(e) => {
                            if (e.button !== 0) return;
                            e.preventDefault();
                            const next = selectRowRange(
                              vItem.index,
                              leafColumns.length,
                              e.shiftKey,
                              anchorCell
                            );
                            setAnchorCell(next.anchor);
                            setFocusCell(next.focus);
                            scrollRef.current?.focus({ preventScroll: true });
                          }}
                          title="Click to select row (Shift+Click to extend)"
                          className="sticky left-0 z-10 flex w-14 shrink-0 cursor-pointer items-stretch border-r border-zinc-900 bg-zinc-950 shadow-[2px_0_4px_-2px_rgba(0,0,0,0.35)] select-none"
                        >
                          <div
                            className={`flex h-full w-full items-center justify-end px-2 text-[11px] transition ${
                              selectionBounds &&
                              vItem.index >= selectionBounds.minRow &&
                              vItem.index <= selectionBounds.maxRow
                                ? "bg-sky-500/15 font-medium text-sky-300"
                                : "text-zinc-600 hover:bg-zinc-800/70 hover:text-zinc-300"
                            }`}
                          >
                            {displayIndex}
                          </div>
                        </div>

                        {visibleLeafColumns.map((tableCol, colIdx) => {
                          const leaf = leafColumns[colIdx];
                          if (!leaf) return null;
                          const val = extractCellValue(
                            rowData?.values,
                            leaf.rootColIdx,
                            leaf.fieldPath
                          );
                          const isSelected =
                            selectionBounds !== null &&
                            vItem.index >= selectionBounds.minRow &&
                            vItem.index <= selectionBounds.maxRow &&
                            colIdx >= selectionBounds.minCol &&
                            colIdx <= selectionBounds.maxCol;
                          const isFocus =
                            focusCell?.row === vItem.index &&
                            focusCell?.col === colIdx;

                          const openInspector = () => {
                            if (!rowData) return;
                            openInspectorCell({
                              rowIndex: rowData.rowIndex,
                              columnName: leaf.fullPathName,
                              fieldType: leaf.schema.fieldType,
                              mode: leaf.schema.mode,
                              fields: leaf.schema.fields,
                              value: val,
                            });
                          };

                          const complex = isComplexValue(
                            val,
                            leaf.schema.fieldType,
                            leaf.schema.mode
                          );

                          return (
                            <div
                              key={leaf.key}
                              style={{ width: tableCol.getSize() }}
                              onMouseDown={(e) => {
                                if (e.button !== 0) return;
                                scrollRef.current?.focus({ preventScroll: true });
                                if (e.shiftKey && anchorCell) {
                                  setFocusCell({ row: vItem.index, col: colIdx });
                                } else {
                                  setAnchorCell({ row: vItem.index, col: colIdx });
                                  setFocusCell({ row: vItem.index, col: colIdx });
                                  isDraggingRef.current = true;
                                }
                              }}
                              onMouseEnter={() => {
                                if (isDraggingRef.current) {
                                  setFocusCell({ row: vItem.index, col: colIdx });
                                }
                              }}
                              onDoubleClick={openInspector}
                              onContextMenu={(e) =>
                                openCellContextMenu(e, vItem.index, colIdx, rowData)
                              }
                              className={`group/cell flex shrink-0 items-center justify-between gap-1 truncate border-r border-zinc-900 px-2.5 select-none ${
                                isFocus
                                  ? "bg-sky-500/20 ring-2 ring-inset ring-sky-400"
                                  : isSelected
                                    ? "bg-sky-500/15 ring-1 ring-inset ring-sky-500/40"
                                    : ""
                              }`}
                            >
                              <div className="min-w-0 flex-1 truncate">
                                {rowData ? (
                                  <CellValueRenderer
                                    value={val}
                                    fieldType={leaf.schema.fieldType}
                                    mode={leaf.schema.mode}
                                    onInspect={openInspector}
                                  />
                                ) : (
                                  <span className="text-zinc-700">…</span>
                                )}
                              </div>
                              {rowData && !complex && val !== null && val !== undefined && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openInspector();
                                  }}
                                  title="Inspect value"
                                  className="hidden rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 group-hover/cell:inline-flex"
                                >
                                  <Eye className="h-3 w-3" />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
        )}

        <NestedValueDrawer
          cell={inspectedCell}
          onClose={() => setInspectedCell(null)}
        />
        {!inspectedCell && (
          <SelectionStatsDrawer
            open={statsOpen}
            stats={selectionStats}
            loading={statsLoading}
            error={statsError}
            onClose={() => setStatsOpen(false)}
          />
        )}

        {/* Single-Icon-Wide Vertical Tool Rail */}
        <div className="flex w-9 shrink-0 flex-col items-center gap-1 border-l border-zinc-800 bg-zinc-900/45 py-1.5">
          <button
            type="button"
            onClick={() => {
              if (recordViewOpen) {
                setRecordViewOpen(false);
              }
              setShowFilters((v) => !v);
            }}
            title={
              activeFilterCount > 0
                ? `Toggle column filters (${activeFilterCount} active)`
                : "Filter result rows by column values"
            }
            className={`relative flex h-7 w-7 items-center justify-center rounded border transition ${
              showFilters || activeFilterCount > 0
                ? "border-sky-500/50 bg-sky-500/15 text-sky-300"
                : "border-transparent text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            }`}
          >
            <Filter className="h-3.5 w-3.5" />
            {activeFilterCount > 0 && (
              <span className="absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-sky-500 px-0.5 font-mono-code text-[9px] font-semibold text-zinc-950">
                {activeFilterCount}
              </span>
            )}
          </button>

          {activeFilterCount > 0 && (
            <button
              type="button"
              onClick={clearAllFilters}
              title="Clear all column filters"
              className="flex h-7 w-7 items-center justify-center rounded border border-transparent text-amber-300 transition hover:bg-zinc-800 hover:text-amber-200"
            >
              <FilterX className="h-3.5 w-3.5" />
            </button>
          )}

          {hasExpandableRecords && !recordViewOpen && (
            <button
              type="button"
              onClick={allRecordsExpanded ? collapseAllRecords : expandAllRecords}
              title={
                allRecordsExpanded
                  ? "Collapse all expanded RECORD columns"
                  : "Expand all RECORD columns into sub-columns"
              }
              className={`flex h-7 w-7 items-center justify-center rounded border transition ${
                expandedRecordKeys.size > 0
                  ? "border-violet-500/50 bg-violet-500/15 text-violet-300"
                  : "border-transparent text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              }`}
            >
              {allRecordsExpanded ? (
                <FoldHorizontal className="h-3.5 w-3.5" />
              ) : (
                <UnfoldHorizontal className="h-3.5 w-3.5" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={toggleRecordView}
            title={
              recordViewOpen
                ? "Back to Grid View (Tab)"
                : "Pivoted Record View for selected row(s) (Tab)"
            }
            className={`flex h-7 w-7 items-center justify-center rounded border transition ${
              recordViewOpen
                ? "border-sky-500/50 bg-sky-500/15 text-sky-300"
                : "border-transparent text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            }`}
          >
            {recordViewOpen ? (
              <Table2 className="h-3.5 w-3.5" />
            ) : (
              <Rows3 className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setCopyColumnsOpen(true)}
            title="Copy column names with custom separator..."
            className="flex h-7 w-7 items-center justify-center rounded border border-transparent text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
          >
            <Columns3 className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={toggleStatsPanel}
            title="Calculations side panel (SUM, AVG, MIN, MAX)"
            className={`flex h-7 w-7 items-center justify-center rounded border transition ${
              statsOpen
                ? "border-sky-500/50 bg-sky-500/15 text-sky-300"
                : "border-transparent text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            }`}
          >
            <Sigma className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() =>
              void (hasMultiCellSelection
                ? copySelection("markdown")
                : copyAllAsMarkdown())
            }
            disabled={visibleRowCount === 0}
            title={
              hasMultiCellSelection
                ? "Copy selected cells as Markdown"
                : "Copy result set as Markdown"
            }
            className="flex h-7 w-7 items-center justify-center rounded border border-transparent text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
          >
            {copiedMode === "markdown" ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <FileText className="h-3.5 w-3.5" />
            )}
          </button>

          {hasMultiCellSelection && (
            <>
              <div className="my-0.5 h-px w-5 bg-zinc-800" />
              <button
                type="button"
                onClick={() => void copySelection("tsv", false)}
                title="Copy selected cells — values only (Ctrl+C)"
                className="flex h-7 w-7 items-center justify-center rounded border border-transparent text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
              >
                {copiedMode === "tsv" ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={() => void copySelection("tsv", true)}
                title="Copy selected cells with headers (Ctrl+Shift+C)"
                className="flex h-7 w-7 items-center justify-center rounded border border-transparent text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
              >
                {copiedMode === "tsv-headers" ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <CopyPlus className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={() => void copySelection("json")}
                title="Copy selected cells as JSON"
                className="flex h-7 w-7 items-center justify-center rounded border border-transparent text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
              >
                {copiedMode === "json" ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <FileJson className="h-3.5 w-3.5" />
                )}
              </button>
            </>
          )}
        </div>
      </div>

      <CopyColumnsPopover
        open={copyColumnsOpen}
        schema={projectedSchemaForCopy}
        selectedColIndices={selectedColIndices}
        onClose={() => setCopyColumnsOpen(false)}
      />

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </div>
  );
}
