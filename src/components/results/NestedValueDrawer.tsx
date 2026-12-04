import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Table2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { extractRepeatedRecordTable } from "../../lib/result-columns";
import type { ColumnSchema } from "../../types/ipc";
import { CellValueRenderer } from "./CellValueRenderer";

export interface InspectedCell {
  rowIndex: number;
  columnName: string;
  fieldType: string;
  mode: string;
  fields?: ColumnSchema[];
  value: unknown;
}

interface DrillFrame {
  label: string;
  fieldType: string;
  mode: string;
  fields?: ColumnSchema[];
  value: unknown;
}

interface NestedValueDrawerProps {
  cell: InspectedCell | null;
  onClose: () => void;
}

export function NestedValueDrawer({ cell, onClose }: NestedValueDrawerProps) {
  const [drillStack, setDrillStack] = useState<DrillFrame[]>([]);
  const [viewMode, setViewMode] = useState<"table" | "tree" | "json">("tree");
  const [copiedMode, setCopiedMode] = useState<"json" | "tsv" | null>(null);

  useEffect(() => {
    setDrillStack([]);
    setCopiedMode(null);
  }, [cell]);

  const activeItem: DrillFrame | null = useMemo(() => {
    if (!cell) return null;
    if (drillStack.length > 0) {
      return drillStack[drillStack.length - 1];
    }
    return {
      label: cell.columnName,
      fieldType: cell.fieldType,
      mode: cell.mode,
      fields: cell.fields,
      value: cell.value,
    };
  }, [cell, drillStack]);

  const repeatedTable = useMemo(() => {
    if (!activeItem) return null;
    return extractRepeatedRecordTable(activeItem.value, activeItem.fields);
  }, [activeItem]);

  useEffect(() => {
    if (!activeItem) return;
    setViewMode(repeatedTable !== null ? "table" : "tree");
  }, [activeItem, repeatedTable]);

  if (!cell || !activeItem) return null;

  const prettyJson =
    typeof activeItem.value === "string"
      ? activeItem.value
      : JSON.stringify(activeItem.value, null, 2);

  const handleCopyJson = async () => {
    await navigator.clipboard.writeText(prettyJson ?? "null");
    setCopiedMode("json");
    window.setTimeout(() => setCopiedMode(null), 1500);
  };

  const handleCopyTsv = async () => {
    if (!repeatedTable) return;
    const header = repeatedTable.columns.map((c) => c.name).join("\t");
    const lines = repeatedTable.rows.map((row) =>
      repeatedTable.columns
        .map((c) => {
          const val = row?.[c.name];
          if (val === null || val === undefined) return "";
          if (typeof val === "object") return JSON.stringify(val);
          return String(val);
        })
        .join("\t")
    );
    await navigator.clipboard.writeText([header, ...lines].join("\n"));
    setCopiedMode("tsv");
    window.setTimeout(() => setCopiedMode(null), 1500);
  };

  const isWideTable = viewMode === "table" && repeatedTable !== null;

  return (
    <aside
      className={`flex shrink-0 flex-col border-l border-zinc-800 bg-zinc-950 transition-[width] ${
        isWideTable ? "w-[540px] max-w-[55vw]" : "w-96"
      }`}
    >
      <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
            {drillStack.length > 0 && (
              <button
                type="button"
                onClick={() => setDrillStack((prev) => prev.slice(0, -1))}
                title="Back to parent value"
                className="rounded border border-zinc-800 bg-zinc-900 p-0.5 text-zinc-300 hover:bg-zinc-800 hover:text-white"
              >
                <ArrowLeft className="h-3 w-3" />
              </button>
            )}
            <span className="truncate" title={activeItem.label}>
              {activeItem.label}
            </span>
            <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-normal text-zinc-400">
              {activeItem.mode === "REPEATED"
                ? `ARRAY<${activeItem.fieldType}>`
                : activeItem.fieldType}
            </span>
          </div>
          <div className="mt-0.5 truncate text-[11px] text-zinc-500">
            Row #{cell.rowIndex + 1}
            {drillStack.length > 0 && (
              <span className="ml-1.5 text-zinc-400">
                · {[cell.columnName, ...drillStack.map((d) => d.label)].join(" › ")}
              </span>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="ml-2 rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-900/40 px-3 py-1.5 text-xs">
        <div className="flex items-center gap-1">
          {repeatedTable !== null && (
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={`flex items-center gap-1 rounded px-2 py-0.5 text-[11px] ${
                viewMode === "table"
                  ? "bg-zinc-800 font-medium text-zinc-100"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Table2 className="h-3 w-3 text-sky-400" />
              <span>Table ({repeatedTable.rows.length})</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setViewMode("tree")}
            className={`rounded px-2 py-0.5 text-[11px] ${
              viewMode === "tree"
                ? "bg-zinc-800 font-medium text-zinc-100"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            Tree
          </button>
          <button
            type="button"
            onClick={() => setViewMode("json")}
            className={`rounded px-2 py-0.5 text-[11px] ${
              viewMode === "json"
                ? "bg-zinc-800 font-medium text-zinc-100"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            Raw JSON
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {isWideTable && (
            <button
              type="button"
              onClick={() => void handleCopyTsv()}
              className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-800"
            >
              {copiedMode === "tsv" ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" />
                  <span>Copied TSV</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  <span>Copy TSV</span>
                </>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleCopyJson()}
            className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-800"
          >
            {copiedMode === "json" ? (
              <>
                <Check className="h-3 w-3 text-emerald-400" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                <span>Copy JSON</span>
              </>
            )}
          </button>
        </div>
      </div>

      {viewMode === "table" && repeatedTable !== null ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="border-b border-zinc-800/80 bg-zinc-950 px-3 py-1 text-[10px] text-zinc-500">
            {repeatedTable.rows.length.toLocaleString()} item(s) ·{" "}
            {repeatedTable.columns.length} field(s)
          </div>
          {repeatedTable.rows.length === 0 ? (
            <div className="flex flex-1 items-center justify-center p-4 text-xs text-zinc-500">
              Empty array (0 items).
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-auto">
              <table className="w-full border-collapse text-left font-mono-code text-[11px]">
                <thead className="sticky top-0 z-10 border-b border-zinc-800 bg-zinc-900">
                  <tr>
                    <th className="w-10 border-r border-zinc-800 px-2 py-1.5 text-right font-normal text-zinc-500">
                      #
                    </th>
                    {repeatedTable.columns.map((subCol) => (
                      <th
                        key={subCol.name}
                        className="min-w-[120px] border-r border-zinc-800 px-2.5 py-1.5 font-sans font-medium text-zinc-200"
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="truncate">{subCol.name}</span>
                          <span className="shrink-0 rounded bg-zinc-800 px-1 py-0.2 text-[9px] font-normal text-zinc-400">
                            {subCol.mode === "REPEATED"
                              ? `ARRAY<${subCol.fieldType}>`
                              : subCol.fieldType}
                          </span>
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-900">
                  {repeatedTable.rows.map((rowObj, idx) => (
                    <tr key={idx} className="hover:bg-zinc-900/50">
                      <td className="border-r border-zinc-900 px-2 py-1.5 text-right text-[10px] text-zinc-500 select-none">
                        {idx}
                      </td>
                      {repeatedTable.columns.map((subCol) => {
                        const subVal =
                          rowObj === null ? null : rowObj[subCol.name] ?? null;
                        return (
                          <td
                            key={subCol.name}
                            className="max-w-[260px] truncate border-r border-zinc-900 px-2.5 py-1.5"
                          >
                            <CellValueRenderer
                              value={subVal}
                              fieldType={subCol.fieldType}
                              mode={subCol.mode}
                              onInspect={() =>
                                setDrillStack((prev) => [
                                  ...prev,
                                  {
                                    label: `[${idx}].${subCol.name}`,
                                    fieldType: subCol.fieldType,
                                    mode: subCol.mode,
                                    fields: subCol.fields,
                                    value: subVal,
                                  },
                                ])
                              }
                            />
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
      ) : (
        <div className="min-h-0 flex-1 overflow-auto p-3 font-mono-code text-xs">
          {viewMode === "json" ||
          typeof activeItem.value !== "object" ||
          activeItem.value === null ? (
            <pre className="whitespace-pre-wrap break-words leading-relaxed text-zinc-200">
              {prettyJson ?? "NULL"}
            </pre>
          ) : (
            <JsonTreeNode
              label="root"
              value={activeItem.value}
              depth={0}
              defaultExpanded
            />
          )}
        </div>
      )}
    </aside>
  );
}

interface JsonTreeNodeProps {
  label: string;
  value: unknown;
  depth: number;
  defaultExpanded?: boolean;
}

function JsonTreeNode({
  label,
  value,
  depth,
  defaultExpanded = false,
}: JsonTreeNodeProps) {
  const [expanded, setExpanded] = useState(defaultExpanded || depth < 2);

  if (value === null || value === undefined) {
    return (
      <div className="flex items-baseline gap-1.5 py-0.5">
        <span className="text-zinc-400">{label}:</span>
        <span className="italic text-zinc-600">NULL</span>
      </div>
    );
  }

  if (typeof value !== "object") {
    return (
      <div className="flex items-baseline gap-1.5 py-0.5">
        <span className="text-zinc-400">{label}:</span>
        {typeof value === "string" ? (
          <span className="break-all text-emerald-300">&quot;{value}&quot;</span>
        ) : typeof value === "boolean" ? (
          <span className="text-amber-300">{String(value)}</span>
        ) : (
          <span className="text-pink-300">{String(value)}</span>
        )}
      </div>
    );
  }

  const isArr = Array.isArray(value);
  const entries = isArr
    ? (value as unknown[]).map((v, i) => [String(i), v] as const)
    : Object.entries(value as Record<string, unknown>);

  return (
    <div className="py-0.5">
      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        className="flex items-center gap-1 text-left text-zinc-300 hover:text-white"
      >
        {expanded ? (
          <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" />
        ) : (
          <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />
        )}
        <span className="text-sky-300">{label}</span>
        <span className="text-zinc-500">
          {isArr ? `[${entries.length}]` : `{${entries.length}}`}
        </span>
      </button>

      {expanded && (
        <div className="ml-3 border-l border-zinc-800 pl-2.5">
          {entries.length === 0 ? (
            <span className="text-zinc-600">{isArr ? "[]" : "{}"}</span>
          ) : (
            entries.map(([k, v]) => (
              <JsonTreeNode key={k} label={k} value={v} depth={depth + 1} />
            ))
          )}
        </div>
      )}
    </div>
  );
}
