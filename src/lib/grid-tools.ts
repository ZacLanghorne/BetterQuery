export interface SeparatorPreset {
  id: string;
  label: string;
  raw: string;
}

export const SEPARATOR_PRESETS: SeparatorPreset[] = [
  { id: "comma_space", label: ", ", raw: ", " },
  { id: "comma", label: ",", raw: "," },
  { id: "newline", label: "Newline (\\n)", raw: "\\n" },
  { id: "comma_newline", label: ",\\n", raw: ",\\n" },
  { id: "tab", label: "Tab (\\t)", raw: "\\t" },
  { id: "pipe", label: " | ", raw: " | " },
];

/**
 * Converts user-typed escape sequences (`\n`, `\t`, `\r\n`, `\\`) into literal separator characters.
 */
export function decodeSeparatorInput(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\\" && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === "n") {
        out += "\n";
        i += 1;
        continue;
      }
      if (next === "r") {
        if (raw[i + 2] === "\\" && raw[i + 3] === "n") {
          out += "\r\n";
          i += 3;
        } else {
          out += "\r";
          i += 1;
        }
        continue;
      }
      if (next === "t") {
        out += "\t";
        i += 1;
        continue;
      }
      if (next === "\\") {
        out += "\\";
        i += 1;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

export function formatColumnNames(
  names: string[],
  separator: string,
  quoteWithBackticks = false
): string {
  const formatted = quoteWithBackticks
    ? names.map((n) => `\`${n.replace(/`/g, "\\`")}\``)
    : names;
  return formatted.join(separator);
}

/**
 * Formats numeric calculation metrics cleanly without IEEE-754 trailing noise.
 */
export function formatStatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  if (Number.isInteger(value)) {
    return value.toLocaleString("en-US");
  }
  const rounded = Number(value.toPrecision(12));
  return rounded.toLocaleString("en-US", {
    maximumFractionDigits: 6,
  });
}

export function formatStatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  const rounded = Number(value.toFixed(2));
  return `${rounded.toLocaleString("en-US", {
    maximumFractionDigits: 2,
  })}%`;
}

export function formatFilterLiteralForValue(val: unknown): string {
  if (val === null || val === undefined) {
    return "null";
  }
  if (typeof val === "object") {
    return JSON.stringify(val);
  }
  return `=${String(val)}`;
}

export function formatSelectionAsTsv(
  headers: string[],
  rows: unknown[][],
  includeHeaders = false
): string {
  const dataLines = rows.map((row) =>
    row
      .map((v) => {
        if (v === null || v === undefined) return "";
        if (typeof v === "object") return JSON.stringify(v);
        return String(v);
      })
      .join("\t")
  );
  if (!includeHeaders) {
    return dataLines.join("\n");
  }
  const headerLine = headers.join("\t");
  return [headerLine, ...dataLines].join("\n");
}

function escapeMarkdownTableCell(value: unknown): string {
  let raw: string;
  if (value === null || value === undefined) {
    raw = "";
  } else if (typeof value === "object") {
    raw = JSON.stringify(value);
  } else {
    raw = String(value);
  }
  return raw.replace(/\r\n|\r|\n/g, " ").replace(/\|/g, "\\|");
}

/**
 * Formats table headers and rows as a GFM pipe table ready to paste into Markdown notes or PRs.
 */
export function formatSelectionAsMarkdown(
  headers: string[],
  rows: unknown[][]
): string {
  if (headers.length === 0) return "";

  const escapedHeaders = headers.map((h) => escapeMarkdownTableCell(h));
  const escapedRows = rows.map((row) =>
    headers.map((_, colIdx) => escapeMarkdownTableCell(row[colIdx]))
  );

  const widths = headers.map((_, colIdx) => {
    let maxLen = Math.max(3, escapedHeaders[colIdx].length);
    for (const row of escapedRows) {
      if (row[colIdx].length > maxLen) {
        maxLen = row[colIdx].length;
      }
    }
    return Math.min(40, maxLen);
  });

  const formatRow = (cells: string[]) =>
    `| ${cells.map((cell, idx) => cell.padEnd(widths[idx])).join(" | ")} |`;

  const headerLine = formatRow(escapedHeaders);
  const sepLine = `| ${widths.map((w) => "-".repeat(w)).join(" | ")} |`;
  const dataLines = escapedRows.map(formatRow);

  return [headerLine, sepLine, ...dataLines].join("\n");
}
