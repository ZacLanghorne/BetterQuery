import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  Rows3,
  Search,
  Table2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatCellValueForClipboard } from "../../lib/context-menu-utils";
import { useToastStore } from "../../store/useToastStore";
import type { ColumnSchema, IndexedRow } from "../../types/ipc";
import { CellValueRenderer } from "./CellValueRenderer";
import type { InspectedCell } from "./NestedValueDrawer";

export const MAX_RECORD_VIEW_ROWS = 25;

interface RecordViewPanelProps {
  schema: ColumnSchema[];
  rows: IndexedRow[];
  loading: boolean;
  totalSelectedRows: number;
  visibleRowCount: number;
  singleRowVirtualIndex: number | null;
  onNavigateSingleRow: (nextVirtualIdx: number) => void;
  onInspectCell: (cell: InspectedCell) => void;
  onClose: () => void;
}

export function RecordViewPanel({
  schema,
  rows,
  loading,
  totalSelectedRows,
  visibleRowCount,
  singleRowVirtualIndex,
  onNavigateSingleRow,
  onInspectCell,
  onClose,
}: RecordViewPanelProps) {
  const { showToast } = useToastStore();
  const [columnSearch, setColumnSearch] = useState("");
  const [copiedJson, setCopiedJson] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement;
      if (inInput) return;

      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const filteredColumns = useMemo(() => {
    const q = columnSearch.trim().toLowerCase();
    return schema
      .map((col, colIdx) => ({ col, colIdx }))
      .filter(({ col }) => {
        if (!q) return true;
        return (
          col.name.toLowerCase().includes(q) ||
          col.fieldType.toLowerCase().includes(q)
        );
      });
  }, [columnSearch, schema]);

  const handleCopyRecordsJson = async () => {
    const objects = rows.map((r) => {
      const obj: Record<string, unknown> = {};
      schema.forEach((col, colIdx) => {
        obj[col.name] = r.values[colIdx] ?? null;
      });
      return obj;
    });
    const payload = objects.length === 1 ? objects[0] : objects;
    await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
    setCopiedJson(true);
    showToast(
      rows.length === 1 ? "Copied record as JSON" : `Copied ${rows.length} records as JSON`,
      "success"
    );
    window.setTimeout(() => setCopiedJson(false), 1500);
  };

  const titleText =
    rows.length === 1
      ? `Record #${rows[0].rowIndex + 1}`
      : rows.length > 1
        ? `${rows.length} Records (Rows #${rows[0].rowIndex + 1}–#${rows[rows.length - 1].rowIndex + 1})`
        : "Record View";

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className="flex min-h-0 flex-1 flex-col bg-zinc-950 outline-none"
    >
      {/* Sub-header for Record View */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/50 px-3 py-1.5 text-xs">
        <div className="flex items-center gap-2">
          <Rows3 className="h-3.5 w-3.5 text-sky-400" />
          <span className="font-medium text-zinc-100">{titleText}</span>
          {totalSelectedRows > MAX_RECORD_VIEW_ROWS && (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
              Showing first {MAX_RECORD_VIEW_ROWS} of{" "}
              {totalSelectedRows.toLocaleString()} selected rows
            </span>
          )}
          {singleRowVirtualIndex !== null && visibleRowCount > 0 && (
            <div className="ml-1 flex items-center gap-1">
              <button
                type="button"
                disabled={singleRowVirtualIndex <= 0}
                onClick={() => onNavigateSingleRow(singleRowVirtualIndex - 1)}
                title="Previous record"
                className="rounded border border-zinc-800 bg-zinc-900 p-0.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={singleRowVirtualIndex >= visibleRowCount - 1}
                onClick={() => onNavigateSingleRow(singleRowVirtualIndex + 1)}
                title="Next record"
                className="rounded border border-zinc-800 bg-zinc-900 p-0.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2 h-3 w-3 text-zinc-500" />
            <input
              type="text"
              value={columnSearch}
              onChange={(e) => setColumnSearch(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              placeholder="Filter fields..."
              className="w-44 rounded border border-zinc-800 bg-zinc-900 py-0.5 pr-6 pl-6 text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:border-sky-500 focus:outline-none"
            />
            {columnSearch && (
              <button
                type="button"
                onClick={() => setColumnSearch("")}
                className="absolute right-1.5 text-zinc-500 hover:text-zinc-300"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <button
            type="button"
            disabled={rows.length === 0}
            onClick={() => void handleCopyRecordsJson()}
            className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
          >
            {copiedJson ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            <span>Copy JSON</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25"
          >
            <Table2 className="h-3 w-3" />
            <span>Back to Grid (Tab)</span>
          </button>
        </div>
      </div>

      {/* Pivoted Body */}
      {loading && rows.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-xs text-zinc-500">
          Loading record(s)...
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-xs text-zinc-500">
          No row selected to inspect in Record View.
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full border-collapse text-left font-mono-code text-xs">
            <thead className="sticky top-0 z-10 border-b border-zinc-800 bg-zinc-900 text-[11px]">
              <tr>
                <th className="w-64 min-w-[220px] border-r border-zinc-800 px-3 py-2 font-sans font-medium text-zinc-300">
                  Field ({filteredColumns.length}/{schema.length})
                </th>
                {rows.map((r) => (
                  <th
                    key={r.rowIndex}
                    className="min-w-[240px] border-r border-zinc-800 px-3 py-2 font-sans font-medium text-zinc-200"
                  >
                    Row #{r.rowIndex + 1}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-900">
              {filteredColumns.map(({ col, colIdx }) => (
                <tr key={`${colIdx}_${col.name}`} className="hover:bg-zinc-900/40">
                  <td className="border-r border-zinc-800/80 bg-zinc-950/60 px-3 py-1.5 align-top font-sans">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-zinc-200">
                        {col.name}
                      </span>
                      <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                        {col.mode === "REPEATED"
                          ? `ARRAY<${col.fieldType}>`
                          : col.fieldType}
                      </span>
                    </div>
                  </td>
                  {rows.map((r) => {
                    const val = r.values[colIdx];
                    const inspect = () =>
                      onInspectCell({
                        rowIndex: r.rowIndex,
                        columnName: col.name,
                        fieldType: col.fieldType,
                        mode: col.mode,
                        fields: col.fields,
                        value: val,
                      });
                    return (
                      <td
                        key={`${r.rowIndex}_${colIdx}`}
                        onDoubleClick={inspect}
                        className="group/rcell max-w-md border-r border-zinc-900 px-3 py-1.5 align-top"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1 break-words">
                            <CellValueRenderer
                              value={val}
                              fieldType={col.fieldType}
                              mode={col.mode}
                              onInspect={inspect}
                            />
                          </div>
                          <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover/rcell:opacity-100">
                            <button
                              type="button"
                              onClick={async (e) => {
                                e.stopPropagation();
                                await navigator.clipboard.writeText(
                                  formatCellValueForClipboard(val)
                                );
                                showToast("Copied value", "success");
                              }}
                              title="Copy value"
                              className="rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                            >
                              <Copy className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                inspect();
                              }}
                              title="Inspect value"
                              className="rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                            >
                              <Eye className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
              {filteredColumns.length === 0 && (
                <tr>
                  <td
                    colSpan={rows.length + 1}
                    className="px-4 py-8 text-center font-sans text-xs text-zinc-500"
                  >
                    No columns match &quot;{columnSearch}&quot;.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
