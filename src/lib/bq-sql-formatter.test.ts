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
});
