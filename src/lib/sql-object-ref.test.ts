import { describe, expect, it } from "vitest";
import { findSqlObjectReferenceAtColumn } from "./sql-object-ref";

describe("findSqlObjectReferenceAtColumn", () => {
  it("resolves backticked 3-part BigQuery object references with hyphens", () => {
    const line = "SELECT * FROM `my-gcp-proj.analytics_core.orders_v1` AS o";
    const start = line.indexOf("`");
    const end = line.indexOf("`", start + 1) + 1;

    const hit = findSqlObjectReferenceAtColumn(line, start + 10);
    expect(hit).toEqual({
      projectId: "my-gcp-proj",
      datasetId: "analytics_core",
      resourceName: "orders_v1",
      startColumn: start + 1,
      endColumn: end + 1,
      rawText: "`my-gcp-proj.analytics_core.orders_v1`",
    });

    // Cursor outside reference returns null
    expect(findSqlObjectReferenceAtColumn(line, 2)).toBeNull();
  });

  it("resolves unquoted 3-part and clause-qualified 2-part references", () => {
    const line = "JOIN core.users u ON u.id = my_proj.raw_events.user_id";

    // Unqualified column alias `u.id` must NOT match as a table
    const aliasCol = line.indexOf("u.id") + 2;
    expect(findSqlObjectReferenceAtColumn(line, aliasCol, "my_proj")).toBeNull();

    // `JOIN core.users` with default project resolves cleanly
    const twoPartCol = line.indexOf("core.users") + 3;
    expect(findSqlObjectReferenceAtColumn(line, twoPartCol, "my_proj")).toEqual({
      projectId: "my_proj",
      datasetId: "core",
      resourceName: "users",
      startColumn: line.indexOf("core.users") + 1,
      endColumn: line.indexOf("core.users") + "core.users".length + 1,
      rawText: "core.users",
    });

    // Unquoted 3-part resolves directly
    const threePartCol = line.indexOf("my_proj.raw_events.user_id") + 10;
    expect(findSqlObjectReferenceAtColumn(line, threePartCol)).toEqual({
      projectId: "my_proj",
      datasetId: "raw_events",
      resourceName: "user_id",
      startColumn: line.indexOf("my_proj.raw_events.user_id") + 1,
      endColumn:
        line.indexOf("my_proj.raw_events.user_id") +
        "my_proj.raw_events.user_id".length +
        1,
      rawText: "my_proj.raw_events.user_id",
    });
  });

  it("ignores references inside SQL comments and string literals", () => {
    const commented = "-- SELECT * FROM `my-proj.ds.tbl`";
    expect(findSqlObjectReferenceAtColumn(commented, 22)).toBeNull();

    const strLit = "SELECT '`my-proj.ds.tbl`' AS example";
    expect(findSqlObjectReferenceAtColumn(strLit, 12)).toBeNull();
  });
});
