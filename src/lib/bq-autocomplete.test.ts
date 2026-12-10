import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clampAutocompleteDebounceMs,
  type CompletionCancellationToken,
  MONACO_DEFAULT_QUICK_SUGGESTIONS_DELAY_MS,
  resolveQuickSuggestionsDelayMs,
  waitForAutocompleteDebounce,
} from "./bq-autocomplete-debounce";
import {
  buildColumnSortText,
  detectCompletionContext,
  extractPrefetchableTables,
  extractReferencedTables,
} from "./bq-sql-context";

function createMockCancellationToken(initiallyCancelled = false) {
  let cancelled = initiallyCancelled;
  const listeners = new Set<() => void>();
  const token: CompletionCancellationToken = {
    get isCancellationRequested() {
      return cancelled;
    },
    onCancellationRequested(listener: () => void) {
      listeners.add(listener);
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
  };
  return {
    token,
    cancel() {
      if (cancelled) return;
      cancelled = true;
      for (const listener of [...listeners]) {
        listener();
      }
    },
    listenerCount() {
      return listeners.size;
    },
  };
}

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

  describe("autocomplete debounce helpers", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("clamps debounce values and resolves Monaco quickSuggestionsDelay", () => {
      expect(clampAutocompleteDebounceMs(0)).toBe(0);
      expect(clampAutocompleteDebounceMs(-50)).toBe(0);
      expect(clampAutocompleteDebounceMs(Number.NaN)).toBe(0);
      expect(clampAutocompleteDebounceMs(undefined)).toBe(0);
      expect(clampAutocompleteDebounceMs(149.6)).toBe(150);
      expect(clampAutocompleteDebounceMs(5000)).toBe(2000);

      expect(resolveQuickSuggestionsDelayMs(0)).toBe(
        MONACO_DEFAULT_QUICK_SUGGESTIONS_DELAY_MS
      );
      expect(resolveQuickSuggestionsDelayMs(250)).toBe(250);
      expect(resolveQuickSuggestionsDelayMs(5000)).toBe(2000);
    });

    it("resolves waitForAutocompleteDebounce immediately for 0ms or pre-cancelled tokens", async () => {
      const active = createMockCancellationToken(false);
      await expect(waitForAutocompleteDebounce(0, active.token)).resolves.toBe(
        true
      );
      expect(active.listenerCount()).toBe(0);

      const precancelled = createMockCancellationToken(true);
      await expect(
        waitForAutocompleteDebounce(300, precancelled.token)
      ).resolves.toBe(false);
      expect(precancelled.listenerCount()).toBe(0);
    });

    it("waits for debounce window and aborts cleanly if cancelled mid-wait", async () => {
      vi.useFakeTimers();

      const mock1 = createMockCancellationToken(false);
      let settled1: boolean | null = null;
      const p1 = waitForAutocompleteDebounce(300, mock1.token).then((v) => {
        settled1 = v;
        return v;
      });
      await vi.advanceTimersByTimeAsync(299);
      expect(settled1).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      await expect(p1).resolves.toBe(true);
      expect(mock1.listenerCount()).toBe(0);

      const mock2 = createMockCancellationToken(false);
      const p2 = waitForAutocompleteDebounce(300, mock2.token);
      await vi.advanceTimersByTimeAsync(100);
      mock2.cancel();
      await expect(p2).resolves.toBe(false);
      expect(mock2.listenerCount()).toBe(0);
    });
  });
});
