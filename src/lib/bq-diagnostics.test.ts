import { describe, expect, it } from "vitest";
import { mapDiagnosticsToMonacoMarkers } from "./bq-diagnostics";

describe("mapDiagnosticsToMonacoMarkers", () => {
  it("maps BigQuery [line:col] diagnostic to exact token range", () => {
    const lines = ["SELECT 1", "SELEC 2 FROM dual"];
    const markers = mapDiagnosticsToMonacoMarkers(
      [
        {
          line: 2,
          column: 1,
          message: "Syntax error: Unexpected identifier SELEC at [2:1]",
          reason: "invalidQuery",
        },
      ],
      (n) => lines[n - 1] ?? "",
      lines.length
    );

    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({
      startLineNumber: 2,
      startColumn: 1,
      endLineNumber: 2,
      endColumn: 6,
      severity: 8,
    });
  });

  it("falls back safely to line 1 for non-positional errors", () => {
    const lines = ["SELECT * FROM missing_tbl"];
    const markers = mapDiagnosticsToMonacoMarkers(
      [
        {
          line: null,
          column: null,
          message: "Not found: Table missing_tbl",
          reason: "notFound",
        },
      ],
      (n) => lines[n - 1] ?? "",
      lines.length
    );

    expect(markers[0].startLineNumber).toBe(1);
    expect(markers[0].startColumn).toBe(1);
  });
});
