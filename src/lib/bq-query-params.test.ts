import { describe, expect, it } from "vitest";
import {
  defaultValueForParamType,
  extractNamedQueryParameters,
  findUnconfiguredQueryParams,
} from "./bq-query-params";

describe("bq-query-params", () => {
  it("extracts unique named query parameters in appearance order", () => {
    const sql = `
      SELECT *
      FROM \`my-proj.analytics.orders\`
      WHERE created_at >= @start_date
        AND country IN UNNEST(@countries)
        AND updated_at >= @start_date
        AND limit_val = @_max_rows_2
    `;
    expect(extractNamedQueryParameters(sql)).toEqual([
      "start_date",
      "countries",
      "_max_rows_2",
    ]);
  });

  it("ignores @ tokens inside comments, strings, backticks, emails, and @@system_vars", () => {
    const sql = `
      -- WHERE x = @ignored_line_comment
      # AND y = @ignored_hash_comment
      /* AND z = @ignored_block_comment */
      SELECT
        @@row_count,
        'user@example.com @ignored_str',
        """triple @ignored_triple""",
        \`proj.ds.tbl@ignored_bt\`,
        @active_region AS region
    `;
    expect(extractNamedQueryParameters(sql)).toEqual(["active_region"]);
  });

  it("identifies only unconfigured query parameters", () => {
    const sql = "SELECT @start_date, @end_date, @country";
    const configured = [
      { name: "@start_date", paramType: "DATE", value: "2026-01-01" },
      { name: "country", paramType: "STRING", value: "US" },
    ];
    expect(findUnconfiguredQueryParams(sql, configured)).toEqual(["end_date"]);
  });

  it("provides sensible defaults per parameter type", () => {
    expect(defaultValueForParamType("BOOL")).toBe("true");
    expect(defaultValueForParamType("INT64")).toBe("0");
    expect(defaultValueForParamType("DATE")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(defaultValueForParamType("STRING")).toBe("");
  });
});
