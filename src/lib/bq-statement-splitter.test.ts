import { describe, expect, it } from "vitest";
import {
  getStatementAtOffset,
  splitBigQueryStatements,
} from "./bq-statement-splitter";

describe("bq-statement-splitter", () => {
  it("splits multiple statements and selects the statement under cursor", () => {
    const sql = [
      "SELECT 1 AS a;",
      "",
      "SELECT word",
      "FROM `bigquery-public-data.samples.shakespeare`",
      "LIMIT 10;",
      "",
      "SELECT 3 AS c;",
    ].join("\n");

    const stmts = splitBigQueryStatements(sql);
    expect(stmts).toHaveLength(3);
    expect(stmts[0].sql).toBe("SELECT 1 AS a;");
    expect(stmts[1].startLine).toBe(3);
    expect(stmts[1].endLine).toBe(5);
    expect(stmts[2].sql).toBe("SELECT 3 AS c;");

    // Cursor inside statement 1
    expect(getStatementAtOffset(sql, 4)?.sql).toBe("SELECT 1 AS a;");
    // Cursor right after semicolon on line 1
    expect(getStatementAtOffset(sql, "SELECT 1 AS a;".length)?.sql).toBe(
      "SELECT 1 AS a;"
    );
    // Cursor inside statement 2
    const idxInSecond = sql.indexOf("shakespeare");
    expect(getStatementAtOffset(sql, idxInSecond)?.sql).toContain("shakespeare");
    // Cursor on blank line before statement 2 picks statement 2
    const blankBetween = sql.indexOf("\n\n") + 1;
    expect(getStatementAtOffset(sql, blankBetween)?.sql).toContain("shakespeare");
    // Cursor at EOF picks last statement
    expect(getStatementAtOffset(sql, sql.length)?.sql).toBe("SELECT 3 AS c;");
  });

  it("ignores semicolons inside strings, backticks, and comments", () => {
    const sql = `
      -- comment ; ignored
      SELECT 'a;b' AS s1, """c;d""" AS s2 /* ; */;
      # hash ; ignored
      SELECT * FROM \`proj.ds.tbl\`;
    `;
    const stmts = splitBigQueryStatements(sql);
    expect(stmts).toHaveLength(2);
    expect(stmts[0].sql).toContain("'a;b'");
    expect(stmts[1].sql).toContain("`proj.ds.tbl`");
  });

  it("handles CASE...END inside normal queries and keeps BEGIN...END scripting blocks intact", () => {
    const sql = `
      SELECT CASE WHEN x > 0 THEN 'pos' ELSE 'neg' END AS sign FROM t;
      BEGIN
        DECLARE x INT64 DEFAULT 1;
        SET x = x + 1;
        SELECT x;
      END;
      SELECT 99;
    `;
    const stmts = splitBigQueryStatements(sql);
    expect(stmts).toHaveLength(3);
    expect(stmts[0].sql).toContain("CASE WHEN");
    expect(stmts[1].sql).toContain("BEGIN");
    expect(stmts[1].sql).toContain("SET x = x + 1;");
    expect(stmts[1].sql).toContain("END;");
    expect(stmts[2].sql).toBe("SELECT 99;");
  });
});
