import { describe, expect, it } from "vitest";
import { formatBigQuerySql } from "./bq-sql-formatter";

describe("formatBigQuerySql", () => {
  it("uppercases keywords and splits top-level clauses while preserving literals and backticks", () => {
    const input =
      "select user_id, sum(amount) as total from `my-proj.sales.orders` where status = 'select from' group by user_id order by total desc limit 10;";
    const formatted = formatBigQuerySql(input);

    expect(formatted).toContain("SELECT user_id,\n  SUM");
    expect(formatted).toContain("\nFROM `my-proj.sales.orders`");
    expect(formatted).toContain("\nWHERE status = 'select from'");
    expect(formatted).toContain("\nGROUP BY user_id");
    expect(formatted).toContain("\nORDER BY total DESC");
    expect(formatted).toContain("\nLIMIT 10;");
  });

  it("preserves comments and formats multi-statement scripts", () => {
    const input = "-- keep comment\nselect 1; select 2;";
    const formatted = formatBigQuerySql(input);
    expect(formatted).toContain("-- keep comment\nSELECT 1;\n\nSELECT 2;");
  });

  it("supports lowercase/preserve casing, custom indent, leading commas, and logical breaks", () => {
    const input =
      "SeLeCt a, b, Count(*) as cnt from `p.d.t` where x between 1 and 5 and y = 2 or z = 3 group by a, b;";
    const formatted = formatBigQuerySql(input, {
      keywordCase: "lower",
      functionCase: "upper",
      indentSize: 4,
      commaStyle: "leading",
      breakLogicalOperators: true,
    });

    expect(formatted).toContain("select a\n    , b\n    , COUNT(*) as cnt");
    expect(formatted).toContain("\nwhere x between 1 and 5\n    and y = 2\n    or z = 3");
    expect(formatted).toContain("\ngroup by a\n    , b;");

    const preserved = formatBigQuerySql("SeLeCt Count(*) FrOm t;", {
      keywordCase: "preserve",
      functionCase: "lower",
    });
    expect(preserved).toBe("SeLeCt count(*)\nFrOm t;");
  });
});
