export type CellTypeCategory =
  | "integer"
  | "decimal"
  | "boolean"
  | "date"
  | "time"
  | "datetime"
  | "timestamp"
  | "interval"
  | "bytes"
  | "geography"
  | "json"
  | "struct"
  | "string";

export function classifyDataType(fieldType: string): CellTypeCategory {
  const upper = fieldType.toUpperCase();
  if (upper === "INT64" || upper === "INTEGER" || upper === "INT" || upper === "SMALLINT" || upper === "BIGINT" || upper === "TINYINT" || upper === "BYTEINT") {
    return "integer";
  }
  if (
    upper === "FLOAT64" ||
    upper === "FLOAT" ||
    upper === "NUMERIC" ||
    upper === "DECIMAL" ||
    upper === "BIGNUMERIC" ||
    upper === "BIGDECIMAL"
  ) {
    return "decimal";
  }
  if (upper === "BOOL" || upper === "BOOLEAN") {
    return "boolean";
  }
  if (upper === "DATE") {
    return "date";
  }
  if (upper === "TIME") {
    return "time";
  }
  if (upper === "DATETIME") {
    return "datetime";
  }
  if (upper === "TIMESTAMP") {
    return "timestamp";
  }
  if (upper === "INTERVAL" || upper.startsWith("RANGE")) {
    return "interval";
  }
  if (upper === "BYTES") {
    return "bytes";
  }
  if (upper === "GEOGRAPHY") {
    return "geography";
  }
  if (upper === "JSON") {
    return "json";
  }
  if (upper === "RECORD" || upper === "STRUCT") {
    return "struct";
  }
  return "string";
}

function formatUtcTimestampFromMs(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(ms);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  const fracMs = d.getUTCMilliseconds();
  if (fracMs === 0) {
    return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
  }
  const frac = String(fracMs).padStart(3, "0").replace(/0+$/, "");
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}.${frac}`;
}

/**
 * Normalizes decoded or raw BigQuery TIMESTAMP / DATETIME / DATE / TIME strings
 * for crisp tabular grid display.
 */
export function formatTemporalDisplay(
  value: unknown,
  fieldType: string
): { main: string; suffix?: string } {
  const raw = String(value).trim();
  const upper = fieldType.toUpperCase();

  if (upper === "TIMESTAMP") {
    if (raw.endsWith(" UTC")) {
      return { main: raw.slice(0, -4), suffix: "UTC" };
    }
    const isoUtc = raw.match(
      /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(?:Z|\+00:00)$/i
    );
    if (isoUtc) {
      const frac = isoUtc[3]?.replace(/0+$/, "") ?? "";
      return {
        main: `${isoUtc[1]} ${isoUtc[2]}${frac ? `.${frac}` : ""}`,
        suffix: "UTC",
      };
    }
    if (/^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw)) {
      const secs = Number(raw);
      if (Number.isFinite(secs)) {
        return { main: formatUtcTimestampFromMs(secs * 1000), suffix: "UTC" };
      }
    }
    return { main: raw };
  }

  if (upper === "DATETIME") {
    const dtMatch = raw.match(
      /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d+))?$/
    );
    if (dtMatch) {
      const frac = dtMatch[3]?.replace(/0+$/, "") ?? "";
      return { main: `${dtMatch[1]} ${dtMatch[2]}${frac ? `.${frac}` : ""}` };
    }
    return { main: raw };
  }

  return { main: raw };
}

export function getCellTypeStyle(
  category: CellTypeCategory,
  value: unknown
): { textClass: string; tabular: boolean } {
  switch (category) {
    case "integer":
      return { textClass: "text-sky-300", tabular: true };
    case "decimal":
      return { textClass: "text-pink-300", tabular: true };
    case "boolean": {
      const boolVal =
        typeof value === "boolean"
          ? value
          : String(value).toLowerCase() === "true";
      return {
        textClass: boolVal ? "text-emerald-400" : "text-rose-400",
        tabular: false,
      };
    }
    case "date":
      return { textClass: "text-teal-300", tabular: true };
    case "time":
    case "datetime":
    case "timestamp":
      return { textClass: "text-cyan-300", tabular: true };
    case "interval":
      return { textClass: "text-indigo-300", tabular: true };
    case "bytes":
      return { textClass: "text-orange-300", tabular: false };
    case "geography":
      return { textClass: "text-lime-300", tabular: false };
    case "json":
    case "struct":
      return { textClass: "text-amber-300", tabular: false };
    default:
      return { textClass: "text-zinc-200", tabular: false };
  }
}
