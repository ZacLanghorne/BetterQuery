import { describe, expect, it } from "vitest";
import {
  buildWildcardExpansionEdit,
  findExpandableWildcardAtOffset,
} from "./bq-wildcard-expand";
import type { CachedColumnInfo } from "../types/ipc";

function makeCol(
  columnPath: string,
  ordinalPos: number,
  dataType = "STRING"
): CachedColumnInfo {
  return {
    columnPath,
    ordinalPos,
    dataType,
    mode: "NULLABLE",
    description: null,
  };
}

describe("bq-wildcard-expand", () => {
  it("detects *, alias.*, EXCEPT/REPLACE, and cursor on SELECT, while ignoring COUNT(*) and multiplication", () => {
    const sql1 = "SELECT * FROM `p.ds.users`";
    const onStar = findExpandableWildcardAtOffset(sql1, sql1.indexOf("*"));
    expect(onStar?.label).toBe("Expand * to Columns");

    const onSelect = findExpandableWildcardAtOffset(sql1, 2);
    expect(onSelect?.label).toBe("Expand * to Columns");

    const outsideSelect = findExpandableWildcardAtOffset(
      sql1,
      sql1.indexOf("users")
    );
    expect(outsideSelect).toBeNull();

    const sqlAlias = "SELECT u.* EXCEPT(secret) FROM `p.ds.users` u";
    const onAliasStar = findExpandableWildcardAtOffset(
      sqlAlias,
      sqlAlias.indexOf("u.*") + 1
    );
    expect(onAliasStar?.label).toBe("Expand u.* to Columns");
    expect(onAliasStar?.wildcard.exceptColumns).toEqual(["secret"]);

    const nonWildcardSql = "SELECT COUNT(*), a * b FROM `p.ds.users`";
    expect(
      findExpandableWildcardAtOffset(
        nonWildcardSql,
        nonWildcardSql.indexOf("COUNT(*)") + 6
      )
    ).toBeNull();
    expect(
      findExpandableWildcardAtOffset(
        nonWildcardSql,
        nonWildcardSql.indexOf("a * b") + 2
      )
    ).toBeNull();
  });

  it("expands single-line SELECT * FROM CTE cleanly", () => {
    const sql = [
      "WITH base AS (",
      "  SELECT 1 as A, 2 as B",
      ")",
      "SELECT * FROM base",
    ].join("\n");

    const target = findExpandableWildcardAtOffset(sql, sql.lastIndexOf("*"));
    expect(target).not.toBeNull();

    const edit = buildWildcardExpansionEdit(sql, target!, {});
    expect(edit).not.toBeNull();

    const result =
      sql.slice(0, edit!.startOffset) +
      edit!.replacementText +
      sql.slice(edit!.endOffset);

    expect(result).toBe(
      [
        "WITH base AS (",
        "  SELECT 1 as A, 2 as B",
        ")",
        "SELECT",
        "  A,",
        "  B",
        "FROM base",
      ].join("\n")
    );
  });

  it("expands SELECT * on a BigQuery table excluding nested RECORD sub-paths and backticking reserved words", () => {
    const sql = `SELECT\n  *\nFROM \`acme.sales.orders\``;
    const target = findExpandableWildcardAtOffset(sql, sql.indexOf("*"));
    expect(target).not.toBeNull();
    expect(target!.requiredTables).toEqual([
      { projectId: "acme", datasetId: "sales", tableName: "orders" },
    ]);

    const edit = buildWildcardExpansionEdit(sql, target!, {
      "acme.sales.orders": [
        makeCol("order_id", 0, "INT64"),
        makeCol("order", 1, "STRING"),
        makeCol("shipping", 2, "RECORD"),
        makeCol("shipping.city", 3, "STRING"),
        makeCol("shipping.zip", 4, "STRING"),
        makeCol("total", 5, "NUMERIC"),
      ],
    });
    expect(edit).not.toBeNull();

    const result =
      sql.slice(0, edit!.startOffset) +
      edit!.replacementText +
      sql.slice(edit!.endOffset);

    expect(result).toBe(
      `SELECT\n  order_id,\n  \`order\`,\n  shipping,\n  total\nFROM \`acme.sales.orders\``
    );
  });

  it("preserves qualifier on alias.* with EXCEPT and REPLACE", () => {
    const sql =
      "SELECT u.* EXCEPT(password_hash) REPLACE(LOWER(u.email) AS email) FROM `p.d.users` u";
    const target = findExpandableWildcardAtOffset(sql, sql.indexOf("u.*"));
    expect(target).not.toBeNull();

    const edit = buildWildcardExpansionEdit(sql, target!, {
      "p.d.users": [
        makeCol("id", 0),
        makeCol("email", 1),
        makeCol("password_hash", 2),
        makeCol("role", 3),
      ],
    });
    expect(edit).not.toBeNull();

    const result =
      sql.slice(0, edit!.startOffset) +
      edit!.replacementText +
      sql.slice(edit!.endOffset);

    expect(result).toBe(
      [
        "SELECT",
        "  u.id,",
        "  LOWER(u.email) AS email,",
        "  u.role",
        "FROM `p.d.users` u",
      ].join("\n")
    );
  });

  it("qualifies columns when expanding bare * across joined sources", () => {
    const sql = `
      WITH a AS (SELECT 1 AS id, 'x' AS name)
      SELECT * FROM a JOIN \`p.d.b\` b ON a.id = b.id
    `;
    const target = findExpandableWildcardAtOffset(sql, sql.lastIndexOf("*"));
    expect(target).not.toBeNull();

    const edit = buildWildcardExpansionEdit(sql, target!, {
      "p.d.b": [makeCol("id", 0), makeCol("amount", 1)],
    });
    expect(edit).not.toBeNull();

    const result =
      sql.slice(0, edit!.startOffset) +
      edit!.replacementText +
      sql.slice(edit!.endOffset);

    expect(result).toContain("a.id,");
    expect(result).toContain("a.name,");
    expect(result).toContain("b.id,");
    expect(result).toContain("b.amount");
  });

  it("supports leading comma style, custom indentSize, and inline sibling columns", () => {
    const sqlLeading = "SELECT * FROM `p.d.tbl`";
    const targetLeading = findExpandableWildcardAtOffset(
      sqlLeading,
      sqlLeading.indexOf("*")
    );
    const editLeading = buildWildcardExpansionEdit(
      sqlLeading,
      targetLeading!,
      {
        "p.d.tbl": [makeCol("col_a", 0), makeCol("col_b", 1)],
      },
      { indentSize: 4, commaStyle: "leading" }
    );
    const resultLeading =
      sqlLeading.slice(0, editLeading!.startOffset) +
      editLeading!.replacementText +
      sqlLeading.slice(editLeading!.endOffset);
    expect(resultLeading).toBe(
      "SELECT\n    col_a\n    , col_b\nFROM `p.d.tbl`"
    );

    const sqlInline = "SELECT 1 AS x, t.* FROM `p.d.tbl` t";
    const targetInline = findExpandableWildcardAtOffset(
      sqlInline,
      sqlInline.indexOf("t.*")
    );
    const editInline = buildWildcardExpansionEdit(sqlInline, targetInline!, {
      "p.d.tbl": [makeCol("col_a", 0), makeCol("col_b", 1)],
    });
    const resultInline =
      sqlInline.slice(0, editInline!.startOffset) +
      editInline!.replacementText +
      sqlInline.slice(editInline!.endOffset);
    expect(resultInline).toBe("SELECT 1 AS x, t.col_a, t.col_b FROM `p.d.tbl` t");
  });
});
