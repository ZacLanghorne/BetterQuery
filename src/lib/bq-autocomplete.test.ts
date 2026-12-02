import { describe, expect, it } from "vitest";
import { detectCompletionContext, extractReferencedTables } from "./bq-sql-context";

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
