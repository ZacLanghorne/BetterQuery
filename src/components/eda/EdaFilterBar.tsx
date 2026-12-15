import { Filter, Plus, RefreshCw, X } from "lucide-react";
import { useMemo, useState } from "react";
import { formatEdaFilterChip } from "../../lib/eda-helpers";
import { useEdaStore } from "../../store/useEdaStore";
import type { EdaFilterOp } from "../../types/ipc";

const OP_LABELS: { op: EdaFilterOp; label: string }[] = [
  { op: "eq", label: "=" },
  { op: "neq", label: "!=" },
  { op: "in", label: "IN (comma list)" },
  { op: "not_in", label: "NOT IN (comma list)" },
  { op: "range", label: "Range [min, max]" },
  { op: "contains", label: "Contains" },
  { op: "is_null", label: "IS NULL" },
  { op: "is_not_null", label: "IS NOT NULL" },
  { op: "is_empty_string", label: 'Empty String ("")' },
  { op: "has_whitespace", label: "Has Whitespace" },
];

export function EdaFilterBar() {
  const {
    preflight,
    scope,
    filters,
    filtersDirty,
    profiling,
    activeTab,
    addFilter,
    removeFilter,
    clearFilters,
    runProfile,
    selectedColumnPaths,
  } = useEdaStore();

  const [adding, setAdding] = useState(false);
  const [colPath, setColPath] = useState("");
  const [op, setOp] = useState<EdaFilterOp>("eq");
  const [valueInput, setValueInput] = useState("");
  const [minInput, setMinInput] = useState("");
  const [maxInput, setMaxInput] = useState("");

  const filterableColumns = useMemo(
    () => (preflight?.columns ?? []).filter((c) => !c.isRestricted),
    [preflight]
  );

  const effectiveCol = useMemo(() => {
    if (colPath) {
      const found = filterableColumns.find((c) => c.columnPath === colPath);
      if (found) return found;
    }
    return filterableColumns[0] ?? null;
  }, [colPath, filterableColumns]);

  const needsSingleValue = op === "eq" || op === "neq" || op === "contains" || op === "in" || op === "not_in";
  const needsRange = op === "range";

  const handleApply = (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveCol) return;

    let values: string[] = [];
    if (op === "in" || op === "not_in") {
      values = valueInput
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (values.length === 0) return;
    } else if (op === "eq" || op === "neq" || op === "contains") {
      if (!valueInput.trim()) return;
      values = [valueInput.trim()];
    } else if (op === "range") {
      if (!minInput.trim() && !maxInput.trim()) return;
    }

    addFilter({
      column: effectiveCol.columnPath,
      fieldType: effectiveCol.dataType,
      op,
      values,
      min: op === "range" ? minInput.trim() || null : null,
      max: op === "range" ? maxInput.trim() || null : null,
    });

    setValueInput("");
    setMinInput("");
    setMaxInput("");
    setAdding(false);
  };

  if (!preflight) return null;

  return (
    <div className="shrink-0 border-b border-zinc-800 bg-zinc-950/95 px-4 py-1.5">
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className="inline-flex items-center gap-1 text-zinc-400">
          <Filter className="h-3 w-3 text-sky-400" />
          <span>Filters:</span>
        </span>

        {filters.length === 0 && !adding && (
          <span className="text-zinc-500">
            None (click values on charts or + Add Filter)
          </span>
        )}

        {filters.map((f) => (
          <span
            key={f.id}
            className="inline-flex items-center gap-1 rounded-md border border-sky-500/35 bg-sky-500/10 px-2 py-0.5 font-mono-code text-[11px] text-sky-200"
          >
            <span className="max-w-56 truncate" title={formatEdaFilterChip(f)}>
              {formatEdaFilterChip(f)}
            </span>
            <button
              type="button"
              onClick={() => removeFilter(f.id)}
              className="rounded p-0.5 text-sky-300 hover:bg-sky-500/20 hover:text-white"
              title="Remove filter"
            >
              <X className="h-2.5 w-2.5" />
            </button>
          </span>
        ))}

        {filters.length > 0 && (
          <button
            type="button"
            onClick={clearFilters}
            className="rounded px-1.5 py-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          >
            Clear all
          </button>
        )}

        {filterableColumns.length > 0 && (
          <button
            type="button"
            onClick={() => setAdding((v) => !v)}
            className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-zinc-200 transition hover:border-zinc-700 hover:bg-zinc-800"
          >
            <Plus className="h-3 w-3 text-sky-400" />
            <span>Add Filter</span>
          </button>
        )}

        {filtersDirty && scope?.mode === "remote" && activeTab === "overview" && (
          <div className="ml-auto flex items-center gap-2 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-amber-200">
            <span>Filters changed — re-profile to update summaries</span>
            <button
              type="button"
              disabled={profiling || selectedColumnPaths.length === 0}
              onClick={() => void runProfile(selectedColumnPaths, true)}
              className="inline-flex items-center gap-1 rounded bg-sky-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-sky-500 disabled:opacity-45"
            >
              <RefreshCw className="h-2.5 w-2.5" />
              <span>Re-profile</span>
            </button>
          </div>
        )}
      </div>

      {adding && effectiveCol && (
        <form
          onSubmit={handleApply}
          className="mt-2 flex flex-wrap items-center gap-2 border-t border-zinc-800/70 pt-2 text-xs"
        >
          <select
            value={effectiveCol.columnPath}
            onChange={(e) => setColPath(e.target.value)}
            aria-label="Filter column"
            className="max-w-52 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 outline-none focus:border-sky-500"
          >
            {filterableColumns.map((c) => (
              <option key={c.columnPath} value={c.columnPath}>
                {c.columnPath} ({c.dataType})
              </option>
            ))}
          </select>

          <select
            value={op}
            onChange={(e) => setOp(e.target.value as EdaFilterOp)}
            aria-label="Filter operator"
            className="rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 outline-none focus:border-sky-500"
          >
            {OP_LABELS.map((item) => (
              <option key={item.op} value={item.op}>
                {item.label}
              </option>
            ))}
          </select>

          {needsSingleValue && (
            <input
              type="text"
              value={valueInput}
              onChange={(e) => setValueInput(e.target.value)}
              placeholder={
                op === "in" || op === "not_in" ? "val1, val2, ..." : "Value..."
              }
              className="w-48 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-sky-500"
              autoFocus
            />
          )}

          {needsRange && (
            <>
              <input
                type="text"
                value={minInput}
                onChange={(e) => setMinInput(e.target.value)}
                placeholder="Min"
                className="w-28 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-sky-500"
                autoFocus
              />
              <span className="text-zinc-500">to</span>
              <input
                type="text"
                value={maxInput}
                onChange={(e) => setMaxInput(e.target.value)}
                placeholder="Max"
                className="w-28 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-sky-500"
              />
            </>
          )}

          <button
            type="submit"
            className="rounded bg-sky-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-sky-500"
          >
            Apply
          </button>
          <button
            type="button"
            onClick={() => setAdding(false)}
            className="rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
          >
            Cancel
          </button>
        </form>
      )}
    </div>
  );
}
