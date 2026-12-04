import { describe, expect, it } from "vitest";
import {
  collectRestrictedColumnSpansForTab,
  mapDiagnosticsToMonacoMarkers,
} from "./bq-diagnostics";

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

  it("maps non-positional policy-tag errors to restricted column spans", () => {
    const lines = [
      "SELECT",
      "  id,",
      "  ssn",
      "FROM mydataset.customers",
    ];
    const markers = mapDiagnosticsToMonacoMarkers(
      [
        {
          line: null,
          column: null,
          message:
            'Access Denied: BigQuery BigQuery: User has neither fine-grained reader nor masked get permission to get data protected by policy tag "Finance : pii" on column mydataset.customers.ssn.',
          reason: "accessDenied",
        },
      ],
      (n) => lines[n - 1] ?? "",
      lines.length
    );

    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({
      startLineNumber: 3,
      startColumn: 3,
      endLineNumber: 3,
      endColumn: 6,
      source: "BigQuery Policy Tag",
      severity: 8,
    });
    expect(markers[0].message).toContain("Finance : pii");
  });

  it("combines multiple restricted columns under a single SELECT * marker", () => {
    const lines = ["SELECT * FROM mydataset.customers"];
    const markers = mapDiagnosticsToMonacoMarkers(
      [
        {
          line: null,
          column: null,
          message:
            'Access Denied: BigQuery BigQuery: User does not have permission to access data protected by policy tag "Finance : pii" on columns mydataset.customers.ssn, mydataset.customers.dob.',
          reason: "accessDenied",
        },
      ],
      (n) => lines[n - 1] ?? "",
      lines.length
    );

    expect(markers).toHaveLength(1);
    expect(markers[0].startLineNumber).toBe(1);
    expect(markers[0].startColumn).toBe(8);
    expect(markers[0].endColumn).toBe(9);
    expect(markers[0].message).toContain("EXCEPT (ssn, dob)");
  });
});

describe("collectRestrictedColumnSpansForTab", () => {
  it("collects spans from runError even when dryRun is null", () => {
    const spans = collectRestrictedColumnSpansForTab(
      "SELECT ssn FROM ds.customers",
      null,
      null,
      'Access Denied: policy tag "Finance : pii" on column ds.customers.ssn.'
    );
    expect(spans).toHaveLength(1);
    expect(spans[0].startColumn).toBe(8);
    expect(spans[0].endColumn).toBe(11);
  });
});
