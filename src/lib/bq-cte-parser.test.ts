import { describe, expect, it } from "vitest";
import {
  parseCtesAndScope,
  resolveCteColumnsMap,
  resolveSourceColumns,
} from "./bq-cte-parser";
import type { CachedColumnInfo } from "../types/ipc";

function makeCol(
  columnPath: string,
  ordinalPos: number,
  dataType = "STRING",
  mode = "NULLABLE",
  description: string | null = null
): CachedColumnInfo {
  return {
    columnPath,
    ordinalPos,
    dataType,
    mode,
    description,
  };
}

describe("bq-cte-parser", () => {
  it("resolves columns in the user's CTE example (WITH base AS (SELECT 1 as A, 2 as B))", () => {
    const sql = [
      "WITH base AS (",
      "SELECT 1 as A, 2 as B",
      ")",
      "SELECT",
      "",
      "FROM base",
    ].join("\n");

    const cursorOffset = sql.indexOf("\nFROM base");
    const scope = parseCtesAndScope(sql, cursorOffset);

    expect(scope.visibleCtes.map((c) => c.name)).toEqual(["base"]);
    expect(scope.activeSources).toEqual([
      { kind: "cte", cteName: "base", alias: null },
    ]);

    const cteMap = resolveCteColumnsMap(scope.allCtes, {});
    const cols = resolveSourceColumns(scope.activeSources[0], cteMap, {});
    expect(cols.map((c) => c.name)).toEqual(["A", "B"]);
  });

  it("handles explicit AS, implicit aliases, CAST, backticks, and unnamed expressions", () => {
    const sql = `
      WITH metrics AS (
        SELECT
          user_id,
          t.created_at,
          CAST(amount AS INT64) AS amount_int,
          SUM(revenue) total_rev,
          CASE WHEN active THEN 1 ELSE 0 END is_active,
          1 + 2,
          COUNT(*),
          \`weird col\`
        FROM \`my-proj.analytics.events\` t
      )
      SELECT m.
      FROM metrics m
    `;
    const cursorOffset = sql.indexOf("m.") + 2;
    const scope = parseCtesAndScope(sql, cursorOffset);
    const cteMap = resolveCteColumnsMap(scope.allCtes, {
      "my-proj.analytics.events": [
        makeCol("user_id", 0, "STRING"),
        makeCol("created_at", 1, "TIMESTAMP", "REQUIRED", "Event time"),
        makeCol("amount", 2, "FLOAT64"),
      ],
    });

    const cols = cteMap.get("metrics") ?? [];
    expect(cols.map((c) => c.name)).toEqual([
      "user_id",
      "created_at",
      "amount_int",
      "total_rev",
      "is_active",
      "weird col",
    ]);
    // Inherited BigQuery types & descriptions for direct column projections
    expect(cols[0].dataType).toBe("STRING");
    expect(cols[1].dataType).toBe("TIMESTAMP");
    expect(cols[1].description).toBe("Event time");
  });

  it("enforces strict scope isolation across chained CTEs and cursor positions", () => {
    const sql = `
      WITH
        cte1 AS (
          SELECT u.id, u.email
          FROM \`acme.core.users\` u
        ),
        cte2 AS (
          SELECT c1.id, o.total
          FROM cte1 c1
          JOIN \`acme.sales.orders\` o ON c1.id = o.user_id
        )
      SELECT
      FROM cte2
    `;

    // 1. Cursor inside cte1: cannot see cte1 or cte2
    const insideCte1 = sql.indexOf("u.email");
    const scope1 = parseCtesAndScope(sql, insideCte1);
    expect(scope1.visibleCtes).toEqual([]);
    expect(scope1.activeSources).toEqual([
      {
        kind: "table",
        projectId: "acme",
        datasetId: "core",
        tableName: "users",
        alias: "u",
      },
    ]);

    // 2. Cursor inside cte2: sees cte1, not cte2
    const insideCte2 = sql.indexOf("o.total");
    const scope2 = parseCtesAndScope(sql, insideCte2);
    expect(scope2.visibleCtes.map((c) => c.name)).toEqual(["cte1"]);

    // 3. Cursor in outer query: sees cte1 & cte2, activeSources is ONLY cte2 (no leaked users/orders)
    const outerCursor = sql.indexOf("FROM cte2") - 1;
    const scopeOuter = parseCtesAndScope(sql, outerCursor);
    expect(scopeOuter.visibleCtes.map((c) => c.name)).toEqual(["cte1", "cte2"]);
    expect(scopeOuter.activeSources).toEqual([
      { kind: "cte", cteName: "cte2", alias: null },
    ]);

    const cteMap = resolveCteColumnsMap(scopeOuter.allCtes, {
      "acme.core.users": [makeCol("id", 0), makeCol("email", 1)],
      "acme.sales.orders": [makeCol("user_id", 0), makeCol("total", 1, "NUMERIC")],
    });
    const outerCols = resolveSourceColumns(
      scopeOuter.activeSources[0],
      cteMap,
      {}
    );
    expect(outerCols.map((c) => c.name)).toEqual(["id", "total"]);
    expect(outerCols[0].dataType).toBe("STRING");
    expect(outerCols[1].dataType).toBe("NUMERIC");
  });

  it("handles WITH RECURSIVE without infinite recursion", () => {
    const sql = `
      WITH RECURSIVE tree AS (
        SELECT 1 AS n, 'root' AS label
        UNION ALL
        SELECT n + 1, label
        FROM tree
        WHERE n < 5
      )
      SELECT * FROM tree
    `;
    const cursor = sql.indexOf("FROM tree", sql.indexOf(")") + 1);
    const scope = parseCtesAndScope(sql, cursor);
    expect(scope.visibleCtes.map((c) => c.name)).toEqual(["tree"]);
    const cteMap = resolveCteColumnsMap(scope.allCtes, {});
    expect((cteMap.get("tree") ?? []).map((c) => c.name)).toEqual([
      "n",
      "label",
    ]);
  });

  it("expands SELECT *, t.*, EXCEPT(...), and REPLACE(...) inside CTEs including nested structs", () => {
    const sql = `
      WITH enriched AS (
        SELECT
          u.* EXCEPT(secret_hash) REPLACE(UPPER(u.name) AS name),
          o.order_id
        FROM \`p.ds.users\` u
        JOIN \`p.ds.orders\` o ON u.id = o.user_id
      )
      SELECT * FROM enriched
    `;
    const cursor = sql.lastIndexOf("enriched");
    const scope = parseCtesAndScope(sql, cursor);
    const tableCols = {
      "p.ds.users": [
        makeCol("id", 0, "INT64"),
        makeCol("name", 1, "STRING"),
        makeCol("secret_hash", 2, "STRING"),
        makeCol("address", 3, "RECORD"),
        makeCol("address.city", 4, "STRING"),
      ],
      "p.ds.orders": [makeCol("order_id", 0, "INT64")],
    };
    const cteMap = resolveCteColumnsMap(scope.allCtes, tableCols);
    const cols = cteMap.get("enriched") ?? [];

    expect(cols.map((c) => ({ name: c.name, isNested: c.isNested }))).toEqual([
      { name: "id", isNested: false },
      { name: "name", isNested: false },
      { name: "address", isNested: false },
      { name: "address.city", isNested: true },
      { name: "order_id", isNested: false },
    ]);
  });

  it("resolves UNION ALL branches independently for activeSources and uses first branch for schema", () => {
    const sql = `
      WITH
        a AS (SELECT 1 AS x UNION ALL SELECT 2 AS y),
        b AS (SELECT 10 AS z)
      SELECT  FROM a
      UNION ALL
      SELECT  FROM b
    `;
    const cursorInSecondBranch = sql.lastIndexOf("FROM b") - 1;
    const scope = parseCtesAndScope(sql, cursorInSecondBranch);
    expect(scope.activeSources).toEqual([
      { kind: "cte", cteName: "b", alias: null },
    ]);

    const cteMap = resolveCteColumnsMap(scope.allCtes, {});
    expect((cteMap.get("a") ?? []).map((c) => c.name)).toEqual(["x"]);
  });

  it("isolates CTEs across separate semicolon-terminated statements", () => {
    const sql = `
      WITH first_cte AS (SELECT 1 AS a)
      SELECT a FROM first_cte;

      SELECT  FROM second_table;
    `;
    const cursorInSecondStmt = sql.indexOf("FROM second_table") - 1;
    const scope = parseCtesAndScope(sql, cursorInSecondStmt);
    expect(scope.visibleCtes).toEqual([]);
  });

  it("supports derived table subqueries, comments, strings, and CREATE/INSERT WITH", () => {
    const sql = `
      CREATE TEMP TABLE tmp_res AS
      WITH base AS (
        -- WITH fake AS (SELECT 1 AS nope)
        SELECT 'SELECT * FROM fake' AS txt, 42 AS num
      )
      SELECT sub.
      FROM (SELECT b.num, b.txt FROM base b) sub
    `;
    const cursor = sql.indexOf("sub.") + 4;
    const scope = parseCtesAndScope(sql, cursor);
    expect(scope.visibleCtes.map((c) => c.name)).toEqual(["base"]);
    expect(scope.activeSources).toHaveLength(1);
    expect(scope.activeSources[0].kind).toBe("subquery");

    const cteMap = resolveCteColumnsMap(scope.allCtes, {});
    const subCols = resolveSourceColumns(scope.activeSources[0], cteMap, {});
    expect(subCols.map((c) => c.name)).toEqual(["num", "txt"]);
  });
});
