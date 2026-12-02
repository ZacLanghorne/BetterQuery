import {
  type ColumnDef,
  type ColumnSizingState,
  flexRender,
  getCoreRowModel,
  useReactTable,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, Check, Copy, Eye } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { tauriApi } from "../../lib/tauri-api";
import type {
  IndexedRow,
  QueryExecutionResult,
  SortDirection,
} from "../../types/ipc";
import { CellValueRenderer, isComplexValue } from "./CellValueRenderer";
import { type InspectedCell, NestedValueDrawer } from "./NestedValueDrawer";

const BLOCK_SIZE = 200;
const MAX_CACHED_BLOCKS = 20;
const ROW_HEIGHT = 30;

interface CellCoord {
  row: number;
  col: number;
}

interface VirtualDataGridProps {
  result: QueryExecutionResult;
}

export function VirtualDataGrid({ result }: VirtualDataGridProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const blocksRef = useRef<Map<number, IndexedRow[]>>(new Map());
  const inFlightBlocksRef = useRef<Set<number>>(new Set());

  const [cacheVersion, setCacheVersion] = useState(0);
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortDir, setSortDir] = useState<SortDirection | null>(null);
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>({});
  const [anchorCell, setAnchorCell] = useState<CellCoord | null>(null);
  const [focusCell, setFocusCell] = useState<CellCoord | null>(null);
  const [inspectedCell, setInspectedCell] = useState<InspectedCell | null>(null);
  const [copiedMode, setCopiedMode] = useState<string | null>(null);

  const totalLoadedRows = result.loadedRows;

  // Reset cache when resultId or sort changes
  useEffect(() => {
    blocksRef.current.clear();
    inFlightBlocksRef.current.clear();
    setAnchorCell(null);
    setFocusCell(null);
    setInspectedCell(null);

    if (sortCol === null && sortDir === null && result.rows.length > 0) {
      const initialRows: IndexedRow[] = result.rows.map((values, idx) => ({
        rowIndex: idx,
        values,
      }));
      blocksRef.current.set(0, initialRows);
    }
    setCacheVersion((v) => v + 1);
  }, [result.resultId, result.rows, sortCol, sortDir]);

  // Reset sort when resultId changes
  useEffect(() => {
    setSortCol(null);
    setSortDir(null);
  }, [result.resultId]);

  const ensureBlock = useCallback(
    (blockIdx: number) => {
      if (blockIdx < 0 || blockIdx * BLOCK_SIZE >= totalLoadedRows) return;
      if (blocksRef.current.has(blockIdx) || inFlightBlocksRef.current.has(blockIdx)) {
        return;
      }

      inFlightBlocksRef.current.add(blockIdx);
      const targetResultId = result.resultId;
      const targetSortCol = sortCol;
      const targetSortDir = sortDir;

      void tauriApi
        .resultsFetchWindow({
          resultId: targetResultId,
          offset: blockIdx * BLOCK_SIZE,
          limit: BLOCK_SIZE,
          sortCol: targetSortCol,
          sortDir: targetSortDir,
        })
        .then((resp) => {
          // LRU trim
          if (blocksRef.current.size >= MAX_CACHED_BLOCKS) {
            const oldestKey = blocksRef.current.keys().next().value;
            if (oldestKey !== undefined) {
              blocksRef.current.delete(oldestKey);
            }
          }
          blocksRef.current.set(blockIdx, resp.rows);
          setCacheVersion((v) => v + 1);
        })
        .catch(() => {})
        .finally(() => {
          inFlightBlocksRef.current.delete(blockIdx);
        });
    },
    [result.resultId, sortCol, sortDir, totalLoadedRows]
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
    count: totalLoadedRows,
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

  const handleHeaderSort = (colIdx: number) => {
    if (sortCol !== colIdx) {
      setSortCol(colIdx);
      setSortDir("asc");
    } else if (sortDir === "asc") {
      setSortDir("desc");
    } else {
      setSortCol(null);
      setSortDir(null);
    }
  };

  const columns = useMemo<ColumnDef<number>[]>(() => {
    return result.schema.map((col, colIdx) => ({
      id: `col_${colIdx}_${col.name}`,
      header: () => (
        <div
          onClick={() => handleHeaderSort(colIdx)}
          className="flex cursor-pointer items-center justify-between gap-1.5 select-none"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-medium text-zinc-100">{col.name}</span>
            <span className="shrink-0 rounded bg-zinc-800 px-1 py-0.2 text-[10px] font-normal text-zinc-400">
              {col.mode === "REPEATED" ? `ARRAY<${col.fieldType}>` : col.fieldType}
            </span>
          </div>
          {sortCol === colIdx &&
            (sortDir === "asc" ? (
              <ArrowUp className="h-3 w-3 shrink-0 text-sky-400" />
            ) : (
              <ArrowDown className="h-3 w-3 shrink-0 text-sky-400" />
            ))}
        </div>
      ),
      size: 180,
      minSize: 80,
      maxSize: 600,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result.schema, sortCol, sortDir]);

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

  const selectionBounds = useMemo(() => {
    if (!anchorCell || !focusCell) return null;
    return {
      minRow: Math.min(anchorCell.row, focusCell.row),
      maxRow: Math.max(anchorCell.row, focusCell.row),
      minCol: Math.min(anchorCell.col, focusCell.col),
      maxCol: Math.max(anchorCell.col, focusCell.col),
    };
  }, [anchorCell, focusCell]);

  const copySelection = useCallback(
    async (format: "tsv" | "json") => {
      if (!selectionBounds) return;
      const { minRow, maxRow, minCol, maxCol } = selectionBounds;
      const rowCount = maxRow - minRow + 1;
      const limit = Math.min(rowCount, 5000);

      // Fetch from Rust so even selections spanning unloaded blocks copy cleanly
      const resp = await tauriApi.resultsFetchWindow({
        resultId: result.resultId,
        offset: minRow,
        limit,
        sortCol,
        sortDir,
      });

      if (format === "tsv") {
        const lines = resp.rows.map((r) => {
          const slice = r.values.slice(minCol, maxCol + 1);
          return slice
            .map((v) => {
              if (v === null || v === undefined) return "";
              if (typeof v === "object") return JSON.stringify(v);
              return String(v);
            })
            .join("\t");
        });
        await navigator.clipboard.writeText(lines.join("\n"));
      } else {
        const objs = resp.rows.map((r) => {
          const out: Record<string, unknown> = {};
          for (let c = minCol; c <= maxCol; c++) {
            const col = result.schema[c];
            if (col) out[col.name] = r.values[c] ?? null;
          }
          return out;
        });
        await navigator.clipboard.writeText(JSON.stringify(objs, null, 2));
      }

      setCopiedMode(format);
      window.setTimeout(() => setCopiedMode(null), 1500);
    },
    [result.resultId, result.schema, selectionBounds, sortCol, sortDir]
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && selectionBounds) {
      e.preventDefault();
      void copySelection("tsv");
    }
  };

  if (result.schema.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-zinc-400">
        Query succeeded ({result.statementType ?? "Statement"} returned no tabular rows).
      </div>
    );
  }

  const totalTableWidth = 56 + table.getTotalSize();

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Grid Action Strip (Selection & Copy) */}
      {selectionBounds && (
        <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-900/60 px-3 py-1 text-[11px] text-zinc-300">
          <span>
            Selected:{" "}
            {selectionBounds.maxRow - selectionBounds.minRow + 1} row(s) ×{" "}
            {selectionBounds.maxCol - selectionBounds.minCol + 1} col(s)
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void copySelection("tsv")}
              className="flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 hover:bg-zinc-800"
            >
              {copiedMode === "tsv" ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              <span>Copy TSV</span>
            </button>
            <button
              type="button"
              onClick={() => void copySelection("json")}
              className="flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 hover:bg-zinc-800"
            >
              {copiedMode === "json" ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              <span>Copy JSON</span>
            </button>
          </div>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <div
          ref={scrollRef}
          tabIndex={0}
          onKeyDown={handleKeyDown}
          className="min-h-0 flex-1 overflow-auto outline-none"
        >
          <div style={{ width: totalTableWidth, minWidth: "100%" }}>
            {/* Sticky Header */}
            <div className="sticky top-0 z-10 flex border-b border-zinc-800 bg-zinc-900 text-xs shadow-xs">
              <div className="w-14 shrink-0 border-r border-zinc-800 px-2 py-2 text-right font-mono-code text-[11px] font-medium text-zinc-500">
                #
              </div>
              {table.getHeaderGroups().map((hg) =>
                hg.headers.map((header) => (
                  <div
                    key={header.id}
                    style={{ width: header.getSize() }}
                    className="relative shrink-0 border-r border-zinc-800 px-2.5 py-2"
                  >
                    {flexRender(
                      header.column.columnDef.header,
                      header.getContext()
                    )}
                    <div
                      onMouseDown={header.getResizeHandler()}
                      onTouchStart={header.getResizeHandler()}
                      className={`absolute top-0 right-0 h-full w-1.5 cursor-col-resize select-none hover:bg-sky-500/60 ${
                        header.column.getIsResizing() ? "bg-sky-500" : ""
                      }`}
                    />
                  </div>
                ))
              )}
            </div>

            {/* Virtualized Rows */}
            <div
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                position: "relative",
              }}
            >
              {virtualItems.map((vItem) => {
                const rowData = getRowAt(vItem.index);
                const displayIndex = rowData ? rowData.rowIndex + 1 : vItem.index + 1;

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
                    <div className="flex w-14 shrink-0 items-center justify-end border-r border-zinc-900 px-2 text-[11px] text-zinc-600 select-none">
                      {displayIndex}
                    </div>

                    {table.getHeaderGroups()[0].headers.map((header, colIdx) => {
                      const col = result.schema[colIdx];
                      const val = rowData?.values[colIdx];
                      const isSelected =
                        selectionBounds !== null &&
                        vItem.index >= selectionBounds.minRow &&
                        vItem.index <= selectionBounds.maxRow &&
                        colIdx >= selectionBounds.minCol &&
                        colIdx <= selectionBounds.maxCol;

                      const openInspector = () => {
                        if (!rowData) return;
                        setInspectedCell({
                          rowIndex: rowData.rowIndex,
                          columnName: col.name,
                          fieldType: col.fieldType,
                          mode: col.mode,
                          value: val,
                        });
                      };

                      const complex = isComplexValue(val, col.fieldType, col.mode);

                      return (
                        <div
                          key={header.id}
                          style={{ width: header.getSize() }}
                          onClick={(e) => {
                            if (e.shiftKey && anchorCell) {
                              setFocusCell({ row: vItem.index, col: colIdx });
                            } else {
                              setAnchorCell({ row: vItem.index, col: colIdx });
                              setFocusCell({ row: vItem.index, col: colIdx });
                            }
                          }}
                          onDoubleClick={openInspector}
                          className={`group/cell flex shrink-0 items-center justify-between gap-1 truncate border-r border-zinc-900 px-2.5 ${
                            isSelected ? "bg-sky-500/15 ring-1 ring-inset ring-sky-500/40" : ""
                          }`}
                        >
                          <div className="min-w-0 flex-1 truncate">
                            {rowData ? (
                              <CellValueRenderer
                                value={val}
                                fieldType={col.fieldType}
                                mode={col.mode}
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
          </div>
        </div>

        <NestedValueDrawer
          cell={inspectedCell}
          onClose={() => setInspectedCell(null)}
        />
      </div>
    </div>
  );
}
