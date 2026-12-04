import type { editor } from "monaco-editor/esm/vs/editor/editor.api";
import type { DryRunResponse, SqlDiagnostic } from "../types/ipc";
import {
  collectDryRunErrorText,
  findRestrictedColumnSpansInSql,
  formatRestrictedExceptClause,
  parseRestrictedColumnErrors,
  type RestrictedColumnSpan,
} from "./bq-error-utils";

// Monaco MarkerSeverity.Error = 8
const MARKER_SEVERITY_ERROR = 8;

export function mapDiagnosticsToMonacoMarkers(
  diagnostics: SqlDiagnostic[],
  getLineContent: (lineNumber: number) => string,
  totalLines: number
): editor.IMarkerData[] {
  if (totalLines < 1) return [];

  const fullSql = reconstructSql(getLineContent, totalLines);
  const markers: editor.IMarkerData[] = [];

  for (const diag of diagnostics) {
    if (diag.line === null || diag.column === null) {
      const issues = parseRestrictedColumnErrors(diag.message);
      if (issues.length > 0) {
        const spans = findRestrictedColumnSpansInSql(fullSql, issues);
        if (spans.length > 0) {
          const wildcardGroups = new Map<string, RestrictedColumnSpan[]>();

          for (const span of spans) {
            if (span.matchedViaWildcard) {
              const key = `${span.startLineNumber}:${span.startColumn}:${span.endLineNumber}:${span.endColumn}`;
              const list = wildcardGroups.get(key) ?? [];
              list.push(span);
              wildcardGroups.set(key, list);
              continue;
            }

            const tag = span.issue.policyTag;
            const tableHint = span.issue.tableRef
              ? ` on ${span.issue.tableRef}`
              : "";
            markers.push({
              severity: MARKER_SEVERITY_ERROR,
              startLineNumber: span.startLineNumber,
              startColumn: span.startColumn,
              endLineNumber: span.endLineNumber,
              endColumn: span.endColumn,
              message: `Restricted column "${span.issue.columnName}" (Policy tag: ${tag})${tableHint}\n${diag.message}`,
              source: "BigQuery Policy Tag",
            });
          }

          for (const group of wildcardGroups.values()) {
            const first = group[0];
            const groupIssues = group.map((g) => g.issue);
            const exceptHint = formatRestrictedExceptClause(groupIssues);
            const details = groupIssues
              .map(
                (i) =>
                  `${i.columnPath} [${i.policyTag}]`
              )
              .join(", ");
            markers.push({
              severity: MARKER_SEVERITY_ERROR,
              startLineNumber: first.startLineNumber,
              startColumn: first.startColumn,
              endLineNumber: first.endLineNumber,
              endColumn: first.endColumn,
              message: `Wildcard selects restricted column(s): ${details}${
                exceptHint ? ` — try ${exceptHint}` : ""
              }\n${diag.message}`,
              source: "BigQuery Policy Tag",
            });
          }

          continue;
        }
      }
    }

    const line = clamp(diag.line ?? 1, 1, totalLines);
    const lineText = getLineContent(line);
    const maxCol = Math.max(lineText.length + 1, 2);
    const startCol = clamp(diag.column ?? 1, 1, maxCol);
    const endCol = computeTokenEndColumn(lineText, startCol);

    markers.push({
      severity: MARKER_SEVERITY_ERROR,
      startLineNumber: line,
      startColumn: startCol,
      endLineNumber: line,
      endColumn: endCol,
      message: diag.message,
      source: "BigQuery Dry Run",
    });
  }

  return markers;
}

export function collectRestrictedColumnSpansForTab(
  sql: string,
  dryRun: DryRunResponse | null,
  dryRunError: string | null,
  runError: string | null
): RestrictedColumnSpan[] {
  const dryRunText = collectDryRunErrorText(dryRunError, dryRun);
  const issues = parseRestrictedColumnErrors(
    [dryRunText ?? "", runError ?? ""].filter(Boolean)
  );
  if (issues.length === 0) return [];
  return findRestrictedColumnSpansInSql(sql, issues);
}

function reconstructSql(
  getLineContent: (lineNumber: number) => string,
  totalLines: number
): string {
  const lines: string[] = [];
  for (let i = 1; i <= totalLines; i++) {
    lines.push(getLineContent(i));
  }
  return lines.join("\n");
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
