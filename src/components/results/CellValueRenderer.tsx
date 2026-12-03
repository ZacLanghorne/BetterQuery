import { Braces, List } from "lucide-react";
import {
  classifyDataType,
  formatTemporalDisplay,
  getCellTypeStyle,
} from "../../lib/cell-formatting";

interface CellValueRendererProps {
  value: unknown;
  fieldType: string;
  mode: string;
  onInspect?: () => void;
}

export function isComplexValue(
  value: unknown,
  fieldType: string,
  mode: string
): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "object") return true;
  const upper = fieldType.toUpperCase();
  return (
    mode.toUpperCase() === "REPEATED" ||
    upper === "RECORD" ||
    upper === "STRUCT" ||
    upper === "JSON"
  );
}

export function CellValueRenderer({
  value,
  fieldType,
  mode,
  onInspect,
}: CellValueRendererProps) {
  if (value === null || value === undefined) {
    return <span className="italic text-zinc-600 select-none">NULL</span>;
  }

  if (Array.isArray(value)) {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onInspect?.();
        }}
        className="inline-flex max-w-full items-center gap-1 rounded bg-sky-500/15 px-1.5 py-0.5 text-[11px] text-sky-300 ring-1 ring-sky-500/30 hover:bg-sky-500/25"
        title="Click to inspect ARRAY"
      >
        <List className="h-3 w-3 shrink-0" />
        <span className="truncate">
          ARRAY[{value.length}] {summarizePreview(value)}
        </span>
      </button>
    );
  }

  if (typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>);
    const isJson = fieldType.toUpperCase() === "JSON";
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onInspect?.();
        }}
        className={`inline-flex max-w-full items-center gap-1 rounded px-1.5 py-0.5 text-[11px] ring-1 ${
          isJson
            ? "bg-amber-500/15 text-amber-300 ring-amber-500/30 hover:bg-amber-500/25"
            : "bg-violet-500/15 text-violet-300 ring-violet-500/30 hover:bg-violet-500/25"
        }`}
        title={`Click to inspect ${isJson ? "JSON" : "STRUCT"}`}
      >
        <Braces className="h-3 w-3 shrink-0" />
        <span className="truncate">
          {isJson ? "JSON" : `STRUCT{${keys.length}}`} {summarizePreview(value)}
        </span>
      </button>
    );
  }

  const category = classifyDataType(fieldType);
  const effectiveCategory =
    category === "string" && typeof value === "boolean"
      ? "boolean"
      : category === "string" && typeof value === "number"
        ? Number.isInteger(value)
          ? "integer"
          : "decimal"
        : category;

  const style = getCellTypeStyle(effectiveCategory, value);

  if (
    effectiveCategory === "timestamp" ||
    effectiveCategory === "datetime" ||
    effectiveCategory === "date" ||
    effectiveCategory === "time"
  ) {
    const formatted = formatTemporalDisplay(value, fieldType);
    return (
      <span
        className={`${style.textClass} ${style.tabular ? "tabular-nums" : ""}`}
        title={
          formatted.suffix
            ? `${formatted.main} ${formatted.suffix}`
            : formatted.main
        }
      >
        {formatted.main}
        {formatted.suffix && (
          <span className="ml-1 text-[10px] text-cyan-500/80">
            {formatted.suffix}
          </span>
        )}
      </span>
    );
  }

  const text = String(value);
  if (isComplexValue(value, fieldType, mode)) {
    return <span className="text-amber-300">{text}</span>;
  }

  return (
    <span
      className={`${style.textClass} ${style.tabular ? "tabular-nums" : ""}`}
    >
      {text}
    </span>
  );
}

function summarizePreview(val: unknown): string {
  try {
    const raw = JSON.stringify(val);
    if (raw.length <= 42) return raw;
    return `${raw.slice(0, 39)}...`;
  } catch {
    return "";
  }
}
