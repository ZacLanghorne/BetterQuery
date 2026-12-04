import { describe, expect, it } from "vitest";
import {
  collectDryRunErrorText,
  findRestrictedColumnSpansInSql,
  formatRestrictedColumnsList,
  formatRestrictedColumnsSummary,
  formatRestrictedExceptClause,
  groupRestrictedColumnsByTag,
  parseRestrictedColumnErrors,
} from "./bq-error-utils";

describe("collectDryRunErrorText", () => {
  it("returns dryRunError when provided", () => {
    expect(collectDryRunErrorText("Direct IPC error", null)).toBe(
      "Direct IPC error"
    );
  });

  it("collects and deduplicates diagnostics with locations", () => {
    const text = collectDryRunErrorText(null, {
      valid: false,
      totalBytesProcessed: null,
      estimatedCostUsd: null,
      statementType: "SELECT",
      referencedTables: [],
      diagnostics: [
        { line: 2, column: 5, message: "Unrecognized name: foo", reason: "invalidQuery" },
        { line: 2, column: 5, message: "Unrecognized name: foo", reason: "invalidQuery" },
        {
          line: 4,
          column: 1,
          message: "Syntax error at [4:1]",
          reason: "invalidQuery",
        },
      ],
    });
    expect(text).toBe("[2:5] Unrecognized name: foo\nSyntax error at [4:1]");
  });

  it("returns null for valid dry run", () => {
    expect(
      collectDryRunErrorText(null, {
        valid: true,
        totalBytesProcessed: 1024,
        estimatedCostUsd: 0,
        statementType: "SELECT",
        referencedTables: [],
        diagnostics: [],
      })
    ).toBeNull();
  });
});

describe("parseRestrictedColumnErrors", () => {
  it("parses the single-column BigQuery policy tag example", () => {
    const msg =
      'Access Denied: BigQuery BigQuery: User has neither fine-grained reader nor masked get permission to get data protected by policy tag "Finance : pii" on column mydataset.customers.ssn.';
    const issues = parseRestrictedColumnErrors(msg);

    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      policyTag: "Finance : pii",
      fullColumnRef: "mydataset.customers.ssn",
      tableRef: "mydataset.customers",
      columnPath: "ssn",
      columnName: "ssn",
      topLevelColumn: "ssn",
    });
  });

  it("parses dense multi-column and multi-policy-tag errors", () => {
    const msg = [
      'Access Denied: BigQuery BigQuery: User has neither fine-grained reader nor masked get permission to get data protected by policy tag "Finance : pii" on columns my-proj.mydataset.customers.ssn, my-proj.mydataset.customers.tax_id and my-proj:mydataset.customers.contact.email.',
      'Access Denied: BigQuery BigQuery: User has neither fine-grained reader nor masked get permission to get data protected by policy tag "HR : Compensation" on column my-proj.mydataset.employees.salary;',
    ].join("\n");

    const issues = parseRestrictedColumnErrors(msg);
    expect(issues).toHaveLength(4);
    expect(issues.map((i) => i.columnName)).toEqual([
      "ssn",
      "tax_id",
      "email",
      "salary",
    ]);
    expect(issues[0].tableRef).toBe("my-proj.mydataset.customers");
    expect(issues[2]).toMatchObject({
      tableRef: "my-proj:mydataset.customers",
      columnPath: "contact.email",
      topLevelColumn: "contact",
      columnName: "email",
    });
    expect(issues[3].policyTag).toBe("HR : Compensation");
  });

  it("deduplicates repeated column + policy tag occurrences", () => {
    const issues = parseRestrictedColumnErrors([
      'Access Denied: BigQuery BigQuery: User does not have permission to access data protected by policy tag "Finance : pii" on column ds.customers.ssn.',
      'Access Denied: BigQuery BigQuery: User has neither fine-grained reader nor masked get permission to get data protected by policy tag "Finance : pii" on column `ds.customers.ssn`.',
    ]);
    expect(issues).toHaveLength(1);
  });

  it("groups and formats column lists, EXCEPT clause, and summary", () => {
    const msg = [
      'Access Denied: policy tag "Finance : pii" on columns ds.t.ssn, ds.t.dob.',
      'Access Denied: policy tag "HR : Comp" on column ds.t.salary.',
      'Access Denied: policy tag "Finance : pii" on column myproj:ds.t.contact.email.',
    ].join("\n");

    const issues = parseRestrictedColumnErrors(msg);
    const groups = groupRestrictedColumnsByTag(issues);
    expect(groups).toHaveLength(2);
    expect(groups[0].policyTag).toBe("Finance : pii");
    expect(groups[0].issues.map((i) => i.columnName)).toEqual([
      "ssn",
      "dob",
      "email",
    ]);
    expect(formatRestrictedColumnsList(issues)).toBe("ssn, dob, salary, email");
    expect(formatRestrictedExceptClause(issues)).toBe(
      "EXCEPT (ssn, dob, salary, contact)"
    );
    expect(formatRestrictedColumnsSummary(issues)).toContain(
      "Restricted columns (4):"
    );
    expect(formatRestrictedColumnsSummary(issues)).toContain(
      "- contact.email (myproj:ds.t) — Policy tag: Finance : pii"
    );
  });
});

describe("findRestrictedColumnSpansInSql", () => {
  it("highlights direct and backticked column references while ignoring comments, strings, aliases, and table refs", () => {
    const sql = [
      "-- ssn in comment",
      "/* another ssn */",
      "SELECT",
      "  'ssn' AS literal_label,",
      "  c.id AS ssn,",
      "  c.SSN,",
      "  `ssn`",
      "FROM mydataset.ssn c",
      "WHERE c.ssn IS NOT NULL",
    ].join("\n");

    const issues = parseRestrictedColumnErrors(
      'Access Denied: policy tag "Finance : pii" on column mydataset.customers.ssn.'
    );
    const spans = findRestrictedColumnSpansInSql(sql, issues);

    // Matches: line 6 (`c.SSN`), line 7 (`` `ssn` ``), line 9 (`c.ssn`)
    expect(spans.map((s) => s.startLineNumber)).toEqual([6, 7, 9]);
    expect(spans.every((s) => !s.matchedViaWildcard)).toBe(true);
    expect(spans[0]).toMatchObject({
      startLineNumber: 6,
      startColumn: 5,
      endColumn: 8,
    });
  });

  it("falls back to SELECT * and t.* wildcards when restricted columns are not named explicitly", () => {
    const sql = [
      "SELECT *, COUNT(*) AS cnt, a * b AS prod",
      "FROM mydataset.customers",
    ].join("\n");

    const issues = parseRestrictedColumnErrors(
      'Access Denied: policy tag "Finance : pii" on columns mydataset.customers.ssn, mydataset.customers.dob.'
    );
    const spans = findRestrictedColumnSpansInSql(sql, issues);

    expect(spans).toHaveLength(2);
    expect(spans.every((s) => s.matchedViaWildcard)).toBe(true);
    expect(spans[0]).toMatchObject({
      startLineNumber: 1,
      startColumn: 8,
      endColumn: 9,
    });
  });

  it("falls back to top-level STRUCT column when nested field is restricted", () => {
    const sql = "SELECT customer_id, contact FROM myproj.ds.customers";
    const issues = parseRestrictedColumnErrors(
      'Access Denied: policy tag "Finance : pii" on column myproj:ds.customers.contact.email.'
    );
    const spans = findRestrictedColumnSpansInSql(sql, issues);

    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({
      startLineNumber: 1,
      startColumn: 21,
      endColumn: 28,
      matchedViaWildcard: false,
    });
  });
});
