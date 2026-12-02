import { Check, ChevronDown, ChevronRight, Copy, X } from "lucide-react";
import { useState } from "react";

export interface InspectedCell {
  rowIndex: number;
  columnName: string;
  fieldType: string;
  mode: string;
  value: unknown;
}

interface NestedValueDrawerProps {
  cell: InspectedCell | null;
  onClose: () => void;
}

export function NestedValueDrawer({ cell, onClose }: NestedValueDrawerProps) {
  const [viewMode, setViewMode] = useState<"tree" | "json">("tree");
  const [copied, setCopied] = useState(false);

  if (!cell) return null;

  const prettyJson =
    typeof cell.value === "string"
      ? cell.value
      : JSON.stringify(cell.value, null, 2);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(prettyJson ?? "null");
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <aside className="flex w-96 shrink-0 flex-col border-l border-zinc-800 bg-zinc-950">
      <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
            <span className="truncate">{cell.columnName}</span>
            <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-normal text-zinc-400">
              {cell.mode === "REPEATED" ? `ARRAY<${cell.fieldType}>` : cell.fieldType}
            </span>
          </div>
          <div className="text-[11px] text-zinc-500">Row #{cell.rowIndex + 1}</div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-900/40 px-3 py-1.5 text-xs">
        <div className="flex items-center gap-1">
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

        <button
          type="button"
          onClick={() => void handleCopy()}
          className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-800"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-400" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-3 font-mono-code text-xs">
        {viewMode === "json" || typeof cell.value !== "object" || cell.value === null ? (
          <pre className="whitespace-pre-wrap break-words text-zinc-200 leading-relaxed">
            {prettyJson ?? "NULL"}
          </pre>
        ) : (
          <JsonTreeNode label="root" value={cell.value} depth={0} defaultExpanded />
        )}
      </div>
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
