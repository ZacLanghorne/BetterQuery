import { Check, Columns3, Copy, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  decodeSeparatorInput,
  formatColumnNames,
  SEPARATOR_PRESETS,
} from "../../lib/grid-tools";
import { useToastStore } from "../../store/useToastStore";
import type { ColumnSchema } from "../../types/ipc";

interface CopyColumnsPopoverProps {
  open: boolean;
  schema: ColumnSchema[];
  selectedColIndices: number[];
  onClose: () => void;
}

export function CopyColumnsPopover({
  open,
  schema,
  selectedColIndices,
  onClose,
}: CopyColumnsPopoverProps) {
  const { showToast } = useToastStore();
  const [scope, setScope] = useState<"all" | "selected">("all");
  const [rawSeparator, setRawSeparator] = useState(", ");
  const [quoteBackticks, setQuoteBackticks] = useState(false);
  const [copied, setCopied] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setScope(selectedColIndices.length > 0 ? "selected" : "all");
    setCopied(false);
    window.setTimeout(() => {
      inputRef.current?.focus();
    }, 0);
  }, [open, selectedColIndices.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  const targetNames = useMemo(() => {
    if (scope === "selected" && selectedColIndices.length > 0) {
      return selectedColIndices
        .map((idx) => schema[idx]?.name)
        .filter((name): name is string => Boolean(name));
    }
    return schema.map((c) => c.name);
  }, [schema, scope, selectedColIndices]);

  const decodedSeparator = useMemo(
    () => decodeSeparatorInput(rawSeparator),
    [rawSeparator]
  );

  const formattedOutput = useMemo(
    () => formatColumnNames(targetNames, decodedSeparator, quoteBackticks),
    [decodedSeparator, quoteBackticks, targetNames]
  );

  if (!open) return null;

  const handleCopy = async () => {
    await navigator.clipboard.writeText(formattedOutput);
    setCopied(true);
    showToast(
      `Copied ${targetNames.length} column name${targetNames.length === 1 ? "" : "s"}`,
      "success"
    );
    window.setTimeout(() => {
      onClose();
    }, 250);
  };

  return (
    <div
      onClick={onClose}
      onKeyDown={(e) => e.stopPropagation()}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
            <Columns3 className="h-4 w-4 text-sky-400" />
            <span>Copy Column Names</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3.5 p-4 text-xs">
          {/* Column scope */}
          <div>
            <div className="mb-1.5 text-[11px] font-medium text-zinc-400">
              Columns to Copy
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setScope("all")}
                className={`rounded-md border px-2.5 py-1.5 text-left transition ${
                  scope === "all"
                    ? "border-sky-500/60 bg-sky-500/15 font-medium text-sky-200"
                    : "border-zinc-800 bg-zinc-900/60 text-zinc-300 hover:bg-zinc-900"
                }`}
              >
                All Columns ({schema.length})
              </button>
              <button
                type="button"
                disabled={selectedColIndices.length === 0}
                onClick={() => setScope("selected")}
                className={`rounded-md border px-2.5 py-1.5 text-left transition disabled:cursor-not-allowed disabled:opacity-40 ${
                  scope === "selected"
                    ? "border-sky-500/60 bg-sky-500/15 font-medium text-sky-200"
                    : "border-zinc-800 bg-zinc-900/60 text-zinc-300 hover:bg-zinc-900"
                }`}
              >
                Selected ({selectedColIndices.length})
              </button>
            </div>
          </div>

          {/* Separator presets + custom input */}
          <div>
            <div className="mb-1.5 text-[11px] font-medium text-zinc-400">
              Separator
            </div>
            <div className="mb-2 flex flex-wrap gap-1.5">
              {SEPARATOR_PRESETS.map((preset) => {
                const active = rawSeparator === preset.raw;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setRawSeparator(preset.raw)}
                    className={`rounded border px-2 py-1 font-mono-code text-[11px] transition ${
                      active
                        ? "border-sky-500/60 bg-sky-500/15 text-sky-200"
                        : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            <input
              ref={inputRef}
              type="text"
              value={rawSeparator}
              onChange={(e) => setRawSeparator(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleCopy();
                }
              }}
              placeholder="Custom separator (supports \n, \t)"
              className="w-full rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 font-mono-code text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
            />
          </div>

          {/* Options */}
          <label className="flex cursor-pointer items-center gap-2 text-zinc-300 select-none">
            <input
              type="checkbox"
              checked={quoteBackticks}
              onChange={(e) => setQuoteBackticks(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-900 accent-sky-500"
            />
            <span>
              Wrap names in backticks (
              <code className="rounded bg-zinc-900 px-1 py-0.5 font-mono-code text-[11px] text-zinc-200">
                `column`
              </code>
              )
            </span>
          </label>

          {/* Preview */}
          <div>
            <div className="mb-1 flex items-center justify-between text-[11px] text-zinc-500">
              <span>Preview</span>
              <span>{targetNames.length} column(s)</span>
            </div>
            <pre className="max-h-24 overflow-auto rounded-md border border-zinc-800 bg-zinc-900/70 p-2 font-mono-code text-[11px] whitespace-pre-wrap break-all text-zinc-300">
              {formattedOutput || "(none)"}
            </pre>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-zinc-800 px-4 py-2.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={targetNames.length === 0}
            onClick={() => void handleCopy()}
            className="flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-40"
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            <span>Copy</span>
          </button>
        </div>
      </div>
    </div>
  );
}
