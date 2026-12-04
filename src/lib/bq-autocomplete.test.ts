import { describe, expect, it } from "vitest";
import {
  buildColumnSortText,
  detectCompletionContext,
  extractPrefetchableTables,
  extractReferencedTables,
} from "./bq-sql-context";

describe("bq-autocomplete helpers", () => {
  it("extracts backticked BigQuery tables and optional aliases", () => {
    const sql = `
      SELECT u.id, o.total
      FROM \`acme-prod.analytics.users\` AS u
      JOIN \`acme-prod.sales.orders\` o ON u.id = o.user_id
      WHERE u.active = TRUE
    `;
    const refs = extractReferencedTables(sql);
    expect(refs).toHaveLength(2);
    expect(refs[0]).toEqual({
      projectId: "acme-prod",
      datasetId: "analytics",
      tableName: "users",
      alias: "u",
    });
    expect(refs[1]).toEqual({
      projectId: "acme-prod",
      datasetId: "sales",
      tableName: "orders",
      alias: "o",
    });
  });

  it("extracts two-part dataset.table references when defaultProjectId is given", () => {
    const sql = `
      SELECT u.id, o.total
      FROM analytics.users u
      JOIN \`other-proj.sales.orders\` o ON u.id = o.user_id
      WHERE u.active = TRUE
    `;
    expect(extractReferencedTables(sql)).toEqual([
      {
        projectId: "other-proj",
        datasetId: "sales",
        tableName: "orders",
        alias: "o",
      },
    ]);

    expect(extractReferencedTables(sql, "default-proj")).toEqual([
      {
        projectId: "default-proj",
        datasetId: "analytics",
        tableName: "users",
        alias: "u",
      },
      {
        projectId: "other-proj",
        datasetId: "sales",
        tableName: "orders",
        alias: "o",
      },
    ]);
  });

  it("extracts prefetchable tables while skipping wildcards, UDFs, and comments", () => {
    const sql = `
      -- SELECT * FROM \`ignored-proj.ds.commented_tbl\`
      /* JOIN \`ignored-proj.ds.block_tbl\` */
      SELECT \`acme-prod.udfs.normalize_email\`(u.email)
      FROM analytics.users u
      JOIN \`acme-prod.events.logs_*\` e ON u.id = e.user_id
      -- standalone dropped table token
      \`acme-prod.billing.invoices\`
    `;
    expect(extractPrefetchableTables(sql, "default-proj")).toEqual([
      { projectId: "default-proj", datasetId: "analytics", tableName: "users" },
      { projectId: "acme-prod", datasetId: "billing", tableName: "invoices" },
    ]);
  });

  it("builds sortText in schema order vs alphabetical order", () => {
    const columns = [
      { columnPath: "zebra_col", ordinalPos: 0 },
      { columnPath: "Alpha_col", ordinalPos: 1 },
      { columnPath: "middle_col", ordinalPos: 2 },
    ];

    const schemaSorted = [...columns].sort((a, b) =>
      buildColumnSortText("schema", 0, a.ordinalPos, a.columnPath, 0).localeCompare(
        buildColumnSortText("schema", 0, b.ordinalPos, b.columnPath, 0)
      )
    );
    expect(schemaSorted.map((c) => c.columnPath)).toEqual([
      "zebra_col",
      "Alpha_col",
      "middle_col",
    ]);

    const alphaSorted = [...columns].sort((a, b) =>
      buildColumnSortText("alphabetical", 0, a.ordinalPos, a.columnPath, 0).localeCompare(
        buildColumnSortText("alphabetical", 0, b.ordinalPos, b.columnPath, 0)
      )
    );
    expect(alphaSorted.map((c) => c.columnPath)).toEqual([
      "Alpha_col",
      "middle_col",
      "zebra_col",
    ]);

    // Schema mode groups earlier tables before later tables
    expect(
      buildColumnSortText("schema", 0, 10, "z", 0) <
        buildColumnSortText("schema", 1, 0, "a", 0)
    ).toBe(true);
  });

  it("detects project, dataset, table, and alias completion contexts", () => {
    expect(detectCompletionContext("SELECT * FROM `my-proj.")).toEqual({
      kind: "dataset_for_project",
      projectId: "my-proj",
      prefix: "",
    });
    expect(detectCompletionContext("SELECT * FROM `my-proj.core_ds.ord")).toEqual({
      kind: "resource_for_dataset",
      projectId: "my-proj",
      datasetId: "core_ds",
      prefix: "ord",
    });
    expect(detectCompletionContext("JOIN shakespeare")).toEqual({
      kind: "table_search",
      prefix: "shakespeare",
    });
    expect(detectCompletionContext("SELECT u.em")).toEqual({
      kind: "alias_columns",
      alias: "u",
      prefix: "em",
    });
  });
});
