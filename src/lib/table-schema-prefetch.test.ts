import { describe, expect, it, vi } from "vitest";
import type { ResourceSchemaDetail } from "../types/ipc";
import { createTableSchemaPrefetcher } from "./table-schema-prefetch-core";

function makeSchemaDetail(
  projectId: string,
  datasetId: string,
  resourceName: string
): ResourceSchemaDetail {
  return {
    resource: {
      projectId,
      datasetId,
      resourceName,
      resourceType: "TABLE",
      routineType: null,
      description: null,
      numRows: 10,
      numBytes: 100,
      partitioningInfo: null,
      clusteringFields: [],
      schemaLoadedAt: 1700000000,
      lastSyncedAt: 1700000000,
    },
    columns: [
      {
        columnPath: "id",
        ordinalPos: 0,
        dataType: "INT64",
        mode: "REQUIRED",
        description: null,
      },
    ],
  };
}

describe("table-schema-prefetcher", () => {
  it("skips already-cached tables and fetches missing ones once", async () => {
    const getColumnsBatch = vi.fn(async () => ({
      "p.d.cached_tbl": [
        {
          columnPath: "id",
          ordinalPos: 0,
          dataType: "INT64",
          mode: "NULLABLE",
          description: null,
        },
      ],
    }));
    const fetchResourceSchema = vi.fn(async ({ projectId, datasetId, resourceName }) =>
      makeSchemaDetail(projectId, datasetId, resourceName)
    );
    const onSchemaLoaded = vi.fn();

    const prefetcher = createTableSchemaPrefetcher({
      getColumnsBatch,
      fetchResourceSchema,
      onSchemaLoaded,
    });

    const sql = `
      SELECT * FROM \`p.d.cached_tbl\` a
      JOIN \`p.d.new_tbl\` b ON a.id = b.id
      JOIN \`p.d.events_*\` c ON a.id = c.id
    `;
    await prefetcher.prefetchSchemasForSql(sql);

    expect(getColumnsBatch).toHaveBeenCalledTimes(1);
    expect(getColumnsBatch).toHaveBeenCalledWith([
      ["p", "d", "cached_tbl"],
      ["p", "d", "new_tbl"],
    ]);
    expect(fetchResourceSchema).toHaveBeenCalledTimes(1);
    expect(fetchResourceSchema).toHaveBeenCalledWith({
      projectId: "p",
      datasetId: "d",
      resourceName: "new_tbl",
      forceRefresh: false,
    });
    expect(onSchemaLoaded).toHaveBeenCalledTimes(1);

    // Second call skips both cached_tbl and new_tbl without calling getColumnsBatch
    await prefetcher.prefetchSchemasForSql(sql);
    expect(getColumnsBatch).toHaveBeenCalledTimes(1);
    expect(fetchResourceSchema).toHaveBeenCalledTimes(1);
  });

  it("deduplicates concurrent requests for the same table", async () => {
    let resolveFetch!: (val: ResourceSchemaDetail) => void;
    const fetchResourceSchema = vi.fn(
      () =>
        new Promise<ResourceSchemaDetail>((resolve) => {
          resolveFetch = resolve;
        })
    );
    const prefetcher = createTableSchemaPrefetcher({
      getColumnsBatch: vi.fn(async () => ({})),
      fetchResourceSchema,
    });

    const p1 = prefetcher.ensureTableSchemaCached("p", "d", "orders", {
      skipCacheCheck: true,
    });
    const p2 = prefetcher.ensureTableSchemaCached("p", "d", "orders", {
      skipCacheCheck: true,
    });

    expect(fetchResourceSchema).toHaveBeenCalledTimes(1);
    resolveFetch(makeSchemaDetail("p", "d", "orders"));
    expect(await Promise.all([p1, p2])).toEqual([true, true]);
  });

  it("backs off failed fetches for cooldown duration and retries afterward", async () => {
    let clock = 1_000_000;
    const fetchResourceSchema = vi
      .fn()
      .mockRejectedValueOnce(new Error("Not found"))
      .mockResolvedValueOnce(makeSchemaDetail("p", "d", "typo_tbl"));

    const prefetcher = createTableSchemaPrefetcher({
      getColumnsBatch: vi.fn(async () => ({})),
      fetchResourceSchema,
      now: () => clock,
      failureCooldownMs: 60_000,
    });

    expect(
      await prefetcher.prefetchSchemasForSql("SELECT * FROM `p.d.typo_tbl`")
    ).toBeUndefined();
    expect(fetchResourceSchema).toHaveBeenCalledTimes(1);

    // Still within cooldown -> skipped
    clock += 30_000;
    await prefetcher.prefetchSchemasForSql("SELECT * FROM `p.d.typo_tbl`");
    expect(fetchResourceSchema).toHaveBeenCalledTimes(1);

    // Past cooldown -> retried and succeeds
    clock += 31_000;
    await prefetcher.prefetchSchemasForSql("SELECT * FROM `p.d.typo_tbl`");
    expect(fetchResourceSchema).toHaveBeenCalledTimes(2);
  });
});
