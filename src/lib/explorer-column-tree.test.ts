import { describe, expect, it } from "vitest";
import type { CachedColumnInfo } from "../types/ipc";
import {
  buildVisibleColumnRows,
  makeColumnExpandKey,
} from "./explorer-column-tree";

const SAMPLE_COLUMNS: CachedColumnInfo[] = [
  {
    columnPath: "id",
    ordinalPos: 0,
    dataType: "STRING",
    mode: "REQUIRED",
    description: "Primary ID",
  },
  {
    columnPath: "user",
    ordinalPos: 1,
    dataType: "RECORD",
    mode: "NULLABLE",
    description: null,
  },
  {
    columnPath: "user.email",
    ordinalPos: 2,
    dataType: "STRING",
    mode: "NULLABLE",
    description: null,
  },
  {
    columnPath: "user.address",
    ordinalPos: 3,
    dataType: "STRUCT",
    mode: "NULLABLE",
    description: null,
  },
  {
    columnPath: "user.address.city",
    ordinalPos: 4,
    dataType: "STRING",
    mode: "NULLABLE",
    description: null,
  },
  {
    columnPath: "items",
    ordinalPos: 5,
    dataType: "RECORD",
    mode: "REPEATED",
    description: null,
  },
  {
    columnPath: "items.sku",
    ordinalPos: 6,
    dataType: "STRING",
    mode: "NULLABLE",
    description: null,
  },
];

describe("buildVisibleColumnRows", () => {
  const resKey = "proj.ds.orders";

  it("shows only top-level columns collapsed by default", () => {
    const rows = buildVisibleColumnRows(SAMPLE_COLUMNS, resKey, {});
    expect(rows.map((r) => r.displayName)).toEqual(["id", "user", "items"]);
    expect(rows.map((r) => r.depth)).toEqual([0, 0, 0]);
    expect(rows[0].isRecord).toBe(false);
    expect(rows[0].hasChildren).toBe(false);
    expect(rows[1].isRecord).toBe(true);
    expect(rows[1].hasChildren).toBe(true);
    expect(rows[1].typeLabel).toBe("RECORD");
    expect(rows[2].typeLabel).toBe("ARRAY<RECORD>");
  });

  it("reveals direct sub-columns on RECORD expand while keeping deeper nested STRUCT collapsed", () => {
    const rows = buildVisibleColumnRows(SAMPLE_COLUMNS, resKey, {
      [makeColumnExpandKey(resKey, "user")]: true,
    });
    expect(
      rows.map((r) => `${"  ".repeat(r.depth)}${r.displayName}`)
    ).toEqual(["id", "user", "  email", "  address", "items"]);
    expect(rows[3].isRecord).toBe(true);
    expect(rows[3].hasChildren).toBe(true);
    expect(rows[3].expanded).toBe(false);
  });

  it("reveals multi-level nested grandchildren when inner STRUCT is expanded and hides them when outer collapses", () => {
    const bothExpanded = buildVisibleColumnRows(SAMPLE_COLUMNS, resKey, {
      [makeColumnExpandKey(resKey, "user")]: true,
      [makeColumnExpandKey(resKey, "user.address")]: true,
    });
    expect(
      bothExpanded.map((r) => `${"  ".repeat(r.depth)}${r.displayName}`)
    ).toEqual(["id", "user", "  email", "  address", "    city", "items"]);

    // Collapsing outer RECORD hides nested children even if inner expansion flag remains true
    const outerCollapsed = buildVisibleColumnRows(SAMPLE_COLUMNS, resKey, {
      [makeColumnExpandKey(resKey, "user")]: false,
      [makeColumnExpandKey(resKey, "user.address")]: true,
    });
    expect(outerCollapsed.map((r) => r.displayName)).toEqual([
      "id",
      "user",
      "items",
    ]);
  });

  it("handles empty and unsorted columns cleanly", () => {
    expect(buildVisibleColumnRows([], resKey, {})).toEqual([]);
    const reversed = [...SAMPLE_COLUMNS].reverse();
    const rows = buildVisibleColumnRows(reversed, resKey, {
      [makeColumnExpandKey(resKey, "items")]: true,
    });
    expect(rows.map((r) => r.displayName)).toEqual([
      "id",
      "user",
      "items",
      "sku",
    ]);
  });
});
