import type { editor } from "monaco-editor";
import type { SqlDiagnostic } from "../types/ipc";

// Monaco MarkerSeverity.Error = 8
const MARKER_SEVERITY_ERROR = 8;

export function mapDiagnosticsToMonacoMarkers(
  diagnostics: SqlDiagnostic[],
  getLineContent: (lineNumber: number) => string,
  totalLines: number
): editor.IMarkerData[] {
  if (totalLines < 1) return [];

  return diagnostics.map((diag) => {
    const line = clamp(diag.line ?? 1, 1, totalLines);
    const lineText = getLineContent(line);
    const maxCol = Math.max(lineText.length + 1, 2);
    const startCol = clamp(diag.column ?? 1, 1, maxCol);
    const endCol = computeTokenEndColumn(lineText, startCol);

    return {
      severity: MARKER_SEVERITY_ERROR,
      startLineNumber: line,
      startColumn: startCol,
      endLineNumber: line,
      endColumn: endCol,
      message: diag.message,
      source: "BigQuery Dry Run",
    };
  });
}

function computeTokenEndColumn(lineText: string, startCol: number): number {
  if (!lineText || startCol > lineText.length) {
    return startCol + 1;
  }
  const rest = lineText.slice(startCol - 1);
  const match = /^[`"'A-Za-z0-9_.-]+/.exec(rest);
  if (match && match[0].length > 0) {
    return startCol + match[0].length;
  }
  return Math.min(startCol + 1, lineText.length + 1);
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}
