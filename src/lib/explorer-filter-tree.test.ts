import { describe, expect, it } from "vitest";
import type { SearchHit } from "../types/ipc";
import { buildFilteredTreeRows } from "./explorer-filter-tree";

function makeHit(
  projectId: string,
  datasetId: string,
  resourceName: string,
  resourceType = "TABLE"
): SearchHit {
  return {
    fqn: resourceName
      ? `${projectId}.${datasetId}.${resourceName}`
      : `${projectId}.${datasetId}`,
    projectId,
    datasetId,
    resourceName,
    resourceType,
    description: null,
    isFavourite: false,
    score: 100,
  };
}

describe("buildFilteredTreeRows", () => {
  it("groups search hits into Project -> Dataset -> Resource hierarchy", () => {
    const hits = [
      makeHit("my_project", "my_dataset", "table_x"),
      makeHit("other_project", "ds_b", "table_x_archive", "VIEW"),
      makeHit("my_project", "my_dataset", "my_dataset", "DATASET"),
    ];

    const rows = buildFilteredTreeRows(hits, {});
    expect(rows.map((r) => r.kind)).toEqual([
      "filtered_project",
      "filtered_dataset",
      "filtered_resource",
      "filtered_project",
      "filtered_dataset",
      "filtered_resource",
    ]);

    expect(rows[0]).toMatchObject({
      kind: "filtered_project",
      projectId: "my_project",
    });
    expect(rows[1]).toMatchObject({
      kind: "filtered_dataset",
      projectId: "my_project",
      datasetId: "my_dataset",
    });
    expect(rows[2]).toMatchObject({
      kind: "filtered_resource",
      hit: { resourceName: "table_x" },
    });
  });

  it("handles dataset-only matches and group collapsing", () => {
    const hits = [
      makeHit("proj_a", "analytics_core", "", "DATASET"),
      makeHit("proj_a", "sales", "orders", "TABLE"),
    ];

    const expanded = buildFilteredTreeRows(hits, {});
    expect(expanded.map((r) => r.kind)).toEqual([
      "filtered_project",
      "filtered_dataset",
      "filtered_dataset",
      "filtered_resource",
    ]);

    const collapsed = buildFilteredTreeRows(hits, { "d:proj_a.sales": true });
    expect(collapsed.map((r) => r.kind)).toEqual([
      "filtered_project",
      "filtered_dataset",
      "filtered_dataset",
    ]);
  });

  it("includes extraProjectIds without duplicating projects already in hits", () => {
    const hits = [makeHit("alpha-proj", "core", "events")];
    const rows = buildFilteredTreeRows(hits, {}, [
      "alpha-proj",
      "zeta-unadded",
      "  ",
    ]);

    expect(rows.map((r) => r.kind)).toEqual([
      "filtered_project",
      "filtered_dataset",
      "filtered_resource",
      "filtered_project",
    ]);
    expect(rows[3]).toMatchObject({
      kind: "filtered_project",
      projectId: "zeta-unadded",
      matchCount: 0,
    });
  });
});
