import { describe, expect, it } from "vitest";
import type { ColumnSchema } from "../types/ipc";
import {
  buildProjectedColumnTree,
  collapseRecordKeyAndDescendants,
  collectAllExpandableKeys,
  computeDefaultColumnWidth,
  computeMaxSampledValueWidth,
  extractCellValue,
  extractRepeatedRecordTable,
  formatColumnTypeLabel,
  makeColumnNodeKey,
  MAX_AUTO_RESULT_COLUMN_WIDTH,
  MIN_RESULT_COLUMN_WIDTH,
} from "./result-columns";

const SAMPLE_SCHEMA: ColumnSchema[] = [
  { name: "id", fieldType: "INT64", mode: "REQUIRED", fields: [] },
  {
    name: "address",
    fieldType: "RECORD",
    mode: "NULLABLE",
    fields: [
      { name: "city", fieldType: "STRING", mode: "NULLABLE", fields: [] },
      {
        name: "geo",
        fieldType: "STRUCT",
        mode: "NULLABLE",
        fields: [
          { name: "lat", fieldType: "FLOAT64", mode: "NULLABLE", fields: [] },
          { name: "lng", fieldType: "FLOAT64", mode: "NULLABLE", fields: [] },
        ],
      },
    ],
  },
  {
    name: "items",
    fieldType: "RECORD",
    mode: "REPEATED",
    fields: [
      { name: "sku", fieldType: "STRING", mode: "NULLABLE", fields: [] },
      { name: "qty", fieldType: "INT64", mode: "NULLABLE", fields: [] },
    ],
  },
];

describe("result-columns", () => {
  it("keeps RECORD collapsed initially and expands incrementally across nested levels", () => {
    const collapsed = buildProjectedColumnTree(SAMPLE_SCHEMA, new Set());
    expect(collapsed.leaves.map((l) => l.fullPathName)).toEqual([
      "id",
      "address",
      "items",
    ]);
    expect(collapsed.leaves[1].expandable).toBe(true);
    expect(collapsed.leaves[2].expandable).toBe(false);
    expect(collapsed.leaves[2].repeatedRecord).toBe(true);

    // Expand top-level address -> geo stays collapsed
    const addrExpanded = buildProjectedColumnTree(
      SAMPLE_SCHEMA,
      new Set(["1"])
    );
    expect(addrExpanded.tree[1].kind).toBe("group");
    expect(addrExpanded.leaves.map((l) => l.fullPathName)).toEqual([
      "id",
      "address.city",
      "address.geo",
      "items",
    ]);
    expect(addrExpanded.leaves[1].fieldPath).toEqual(["city"]);
    expect(addrExpanded.leaves[2].expandable).toBe(true);
    expect(addrExpanded.leaves[2].key).toBe(makeColumnNodeKey(1, ["geo"]));

    // Expand nested address.geo as well
    const bothExpanded = buildProjectedColumnTree(
      SAMPLE_SCHEMA,
      new Set(["1", "1:geo"])
    );
    expect(bothExpanded.leaves.map((l) => l.fullPathName)).toEqual([
      "id",
      "address.city",
      "address.geo.lat",
      "address.geo.lng",
      "items",
    ]);
    expect(bothExpanded.leaves[2].fieldPath).toEqual(["geo", "lat"]);
    expect(bothExpanded.leaves[2].parentGroupName).toBe("geo");
  });

  it("collapses target record and its nested descendants without colliding on prefixes", () => {
    const expanded = new Set(["1", "1:geo", "10", "10:nested", "1:geo_extra"]);
    const afterCollapseRoot = collapseRecordKeyAndDescendants(expanded, "1");
    expect(Array.from(afterCollapseRoot)).toEqual(["10", "10:nested"]);

    const afterCollapseNested = collapseRecordKeyAndDescendants(
      expanded,
      "1:geo"
    );
    expect(Array.from(afterCollapseNested)).toEqual([
      "1",
      "10",
      "10:nested",
      "1:geo_extra",
    ]);

    expect(collectAllExpandableKeys(SAMPLE_SCHEMA)).toEqual(["1", "1:geo"]);
  });

  it("extracts nested field values and returns null when parent struct is null", () => {
    const row = [42, { city: "Seattle", geo: { lat: 47.61 } }, []];
    expect(extractCellValue(row, 1, ["city"])).toBe("Seattle");
    expect(extractCellValue(row, 1, ["geo", "lat"])).toBe(47.61);
    expect(extractCellValue(row, 1, ["geo", "missing"])).toBeNull();

    const nullParentRow = [43, null, []];
    expect(extractCellValue(nullParentRow, 1, ["city"])).toBeNull();
    expect(extractCellValue(nullParentRow, 1, ["geo", "lat"])).toBeNull();
  });

  it("extracts repeated record tables from schema or object arrays and rejects primitives", () => {
    const schemaTable = extractRepeatedRecordTable(
      [
        { sku: "A1", qty: 2 },
        { sku: "B2", qty: 5 },
      ],
      SAMPLE_SCHEMA[2].fields
    );
    expect(schemaTable?.columns.map((c) => c.name)).toEqual(["sku", "qty"]);
    expect(schemaTable?.rows).toHaveLength(2);

    const emptySchemaTable = extractRepeatedRecordTable(
      [],
      SAMPLE_SCHEMA[2].fields
    );
    expect(emptySchemaTable?.columns.map((c) => c.name)).toEqual(["sku", "qty"]);
    expect(emptySchemaTable?.rows).toHaveLength(0);

    const inferredTable = extractRepeatedRecordTable([
      { k: "page_title", v: "Home" },
      { k: "user_tier", v: "pro", extra: true },
    ]);
    expect(inferredTable?.columns.map((c) => c.name)).toEqual([
      "k",
      "v",
      "extra",
    ]);

    expect(extractRepeatedRecordTable([1, 2, 3])).toBeNull();
    expect(extractRepeatedRecordTable([])).toBeNull();
  });

  it("formats type labels and computes auto column widths from column names", () => {
    expect(formatColumnTypeLabel(SAMPLE_SCHEMA[0], false)).toBe("INT64");
    expect(formatColumnTypeLabel(SAMPLE_SCHEMA[1], true)).toBe("STRUCT{2}");
    expect(formatColumnTypeLabel(SAMPLE_SCHEMA[2], false)).toBe(
      "ARRAY<RECORD>"
    );

    // Short name clamps to minimum width
    expect(computeDefaultColumnWidth("id", "INT64")).toBe(
      MIN_RESULT_COLUMN_WIDTH
    );

    // Longer column names scale wider proportionally
    const medium = computeDefaultColumnWidth("col_array_of_records", "ARRAY<RECORD>");
    const short = computeDefaultColumnWidth("score", "INTEGER");
    expect(medium).toBeGreaterThan(short);
    expect(medium).toBeGreaterThanOrEqual(190);

    // Expandable records allocate extra width for the expand button
    expect(
      computeDefaultColumnWidth("address", "STRUCT{2}", { expandable: true })
    ).toBeGreaterThan(computeDefaultColumnWidth("address", "STRING"));

    // Extremely long expression names cap cleanly
    expect(
      computeDefaultColumnWidth("a".repeat(120), "STRING")
    ).toBe(MAX_AUTO_RESULT_COLUMN_WIDTH);
  });

  it("sizes columns to max(column name, sampled cell values) up to the sensible cap", () => {
    const schema: ColumnSchema[] = [
      { name: "id", fieldType: "STRING", mode: "NULLABLE", fields: [] },
      { name: "very_long_descriptive_column_name", fieldType: "INT64", mode: "NULLABLE", fields: [] },
      { name: "ts", fieldType: "TIMESTAMP", mode: "NULLABLE", fields: [] },
      SAMPLE_SCHEMA[1], // nested address record
      { name: "blob", fieldType: "STRING", mode: "NULLABLE", fields: [] },
    ];
    const rows = [
      [
        "550e8400-e29b-41d4-a716-446655440000",
        1,
        "1700000000.123",
        { city: "San Francisco", geo: { lat: 37.7749, lng: -122.4194 } },
        "x".repeat(400),
      ],
      [
        "abc",
        2,
        "2026-12-01 10:20:30 UTC",
        { city: "Paris", geo: { lat: 48.8566, lng: 2.3522 } },
        "short",
      ],
    ];

    // Short column name + 36-char UUID expands to fit UUID instead of clamping to 90px
    const idValueWidth = computeMaxSampledValueWidth(rows, 0, [], schema[0]);
    const idColWidth = computeDefaultColumnWidth("id", "STRING", {
      valueWidth: idValueWidth,
    });
    expect(idColWidth).toBeGreaterThanOrEqual(290);
    expect(idColWidth).toBeLessThan(MAX_AUTO_RESULT_COLUMN_WIDTH);

    // Long column name + short value keeps the column name width
    const namedValueWidth = computeMaxSampledValueWidth(rows, 1, [], schema[1]);
    const namedColWidth = computeDefaultColumnWidth(
      "very_long_descriptive_column_name",
      "INT64",
      { valueWidth: namedValueWidth }
    );
    expect(namedColWidth).toBe(
      computeDefaultColumnWidth("very_long_descriptive_column_name", "INT64")
    );

    // Numeric epoch TIMESTAMP uses formatted UTC length
    const tsValueWidth = computeMaxSampledValueWidth(rows, 2, [], schema[2]);
    const tsColWidth = computeDefaultColumnWidth("ts", "TIMESTAMP", {
      valueWidth: tsValueWidth,
    });
    expect(tsColWidth).toBeGreaterThanOrEqual(210);

    // Expanded nested RECORD field measures values along fieldPath
    const citySchema = schema[3].fields[0];
    const cityValueWidth = computeMaxSampledValueWidth(rows, 3, ["city"], citySchema);
    expect(
      computeDefaultColumnWidth("city", "STRING", { valueWidth: cityValueWidth })
    ).toBeGreaterThan(computeDefaultColumnWidth("city", "STRING"));

    // Huge string values clamp to MAX_AUTO_RESULT_COLUMN_WIDTH
    const blobValueWidth = computeMaxSampledValueWidth(rows, 4, [], schema[4]);
    expect(
      computeDefaultColumnWidth("blob", "STRING", { valueWidth: blobValueWidth })
    ).toBe(MAX_AUTO_RESULT_COLUMN_WIDTH);
  });
});
