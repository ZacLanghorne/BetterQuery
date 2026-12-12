import { describe, expect, it } from "vitest";
import {
  applyLeadingCommas,
  buildFullFormatterConfigTemplate,
  formatBigQuerySql,
  formatBigQuerySqlDetailed,
  parseCustomFormatterConfig,
} from "./bq-sql-formatter";

describe("formatBigQuerySql (sql-formatter bigquery dialect)", () => {
  it("formats clauses, CTEs, CASE expressions, backticks, and preserves string literals", () => {
    const input =
      "with base as (select user_id, cast(amount as int64) as amt, case when amount >= 100 then 'high' else 'low' end as tier from `my-proj.sales.orders` where status = 'select from' and created_at >= @start_date) select user_id, sum(amt) as total from base group by user_id order by total desc limit 10;";
    const formatted = formatBigQuerySql(input);

    expect(formatted).toContain("WITH\n");
    expect(formatted).toContain("SELECT");
    expect(formatted).toContain("CAST(amount AS INT64)");
    expect(formatted).toContain("amount >= 100");
    expect(formatted).toContain("FROM\n  base");
    expect(formatted).toContain("'select from'");
    expect(formatted).toContain("@start_date");
    expect(formatted).toContain("`my-proj.sales.orders`");
    expect(formatted).toContain("ORDER BY\n  total DESC");
    expect(formatted).toContain("LIMIT\n  10;");
  });

  it("keeps BigQuery multi-character operators intact without splitting spaces", () => {
    const input =
      "select a || b, c from t where amount >= 10 and qty <= 5 and status != 'X' and code <> 'Y' and flags << 2 > 0 and mask >> 1 > 0;";
    const formatted = formatBigQuerySql(input);

    expect(formatted).toContain("amount >= 10");
    expect(formatted).toContain("qty <= 5");
    expect(formatted).toContain("status != 'X'");
    expect(formatted).toContain("code <> 'Y'");
    expect(formatted).toContain("a || b");
    expect(formatted).toContain("flags << 2");
    expect(formatted).toContain("mask >> 1");
  });

  it("preserves comments and formats multi-statement scripts", () => {
    const input = "-- keep comment\nselect 1; select 2;";
    const formatted = formatBigQuerySql(input);
    expect(formatted).toContain("-- keep comment\nSELECT\n  1;\n\nSELECT\n  2;");
  });

  it("supports lowercase/preserve casing, custom indent, and leading commas", () => {
    const input =
      "SeLeCt a, b, Count(*) as cnt from `p.d.t` where x between 1 and 5 and y = 2 or z = 3 group by a, b;";
    const formatted = formatBigQuerySql(input, {
      keywordCase: "lower",
      functionCase: "upper",
      indentSize: 4,
      commaStyle: "leading",
    });

    expect(formatted).toContain("select\n    a\n    , b\n    , COUNT(*) as cnt");
    expect(formatted).toContain("\n    and y = 2\n    or z = 3");
    expect(formatted).toContain("\ngroup by\n    a\n    , b;");

    const preserved = formatBigQuerySql("SeLeCt Count(*) FrOm t;", {
      keywordCase: "preserve",
      functionCase: "lower",
    });
    expect(preserved).toBe("SeLeCt\n  count(*)\nFrOm\n  t;");
  });

  it("applies deep sql-formatter JSON config overrides (tabularLeft, denseOperators, linesBetweenQueries, newlineBeforeSemicolon)", () => {
    const customConfigJson = JSON.stringify({
      indentStyle: "tabularLeft",
      logicalOperatorNewline: "after",
      denseOperators: true,
      linesBetweenQueries: 2,
      newlineBeforeSemicolon: true,
      dataTypeCase: "lower",
    });

    const formatted = formatBigQuerySql(
      "select cast(id as int64) as cid, a + b from t where a >= 1 and b = 2; select 2;",
      {
        keywordCase: "upper",
        commaStyle: "trailing",
        customConfigJson,
      }
    );

    expect(formatted).toContain("SELECT    CAST(id AS int64)");
    expect(formatted).toContain("a+b");
    expect(formatted).toContain("a>=1 AND");
    expect(formatted).toContain("\n;\n\n\nSELECT");
  });

  it("moves only code-level trailing commas when applying leading commas", () => {
    const sql = [
      "SELECT",
      "  'hello, -- not comma' AS s, -- keep trailing comment",
      "  COALESCE(a, b) AS c,",
      "  d",
      "FROM t",
    ].join("\n");

    const converted = applyLeadingCommas(sql);
    expect(converted).toContain("'hello, -- not comma' AS s -- keep trailing comment\n  , COALESCE(a, b) AS c\n  , d");
  });

  it("validates custom formatter JSON config and builds a valid full template", () => {
    const invalidJson = parseCustomFormatterConfig("{bad json");
    expect(invalidJson.error).toContain("Invalid JSON");

    const invalidType = parseCustomFormatterConfig(
      JSON.stringify({ indentStyle: "unknownStyle" })
    );
    expect(invalidType.error).toContain("indentStyle");

    const withWarning = parseCustomFormatterConfig(
      JSON.stringify({ denseOperators: true, typoOption: 123 })
    );
    expect(withWarning.error).toBeNull();
    expect(withWarning.config.denseOperators).toBe(true);
    expect(withWarning.warnings).toHaveLength(1);

    const template = buildFullFormatterConfigTemplate({
      indentSize: 4,
      commaStyle: "leading",
    });
    const roundTrip = parseCustomFormatterConfig(template);
    expect(roundTrip.error).toBeNull();
    expect(roundTrip.warnings).toEqual([]);
    expect(roundTrip.config.tabWidth).toBe(4);
    expect(roundTrip.config.commaStyle).toBe("leading");

    const detailed = formatBigQuerySqlDetailed("select 1;", {
      customConfigJson: "{",
    });
    expect(detailed.configError).not.toBeNull();
    expect(detailed.formatted).toBe("SELECT\n  1;");
  });

  it("preserves /*md ... */ markdown blocks verbatim across trailing and leading comma formatting", () => {
    const mdBlock = [
      "/*md",
      "# Title",
      "",
      "- Parent item",
      "  - Nested item",
      "",
      "| A | B |",
      "| --- | --- |",
      "| 1 | 2 |",
      "*/",
    ].join("\n");

    const input = `${mdBlock}\nselect a, b from t where x = 1;`;
    const formattedTrailing = formatBigQuerySql(input, { commaStyle: "trailing" });
    expect(formattedTrailing).toContain(mdBlock);
    expect(formattedTrailing).toContain("SELECT\n  a,\n  b\nFROM\n  t");

    const formattedLeading = formatBigQuerySql(input, { commaStyle: "leading" });
    expect(formattedLeading).toContain(mdBlock);
    expect(formattedLeading).toContain("SELECT\n  a\n  , b");
  });
});
