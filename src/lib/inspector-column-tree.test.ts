import { describe, expect, it } from "vitest";
import type { InspectedColumn } from "../types/ipc";
import {
  buildInspectorColumnRows,
  collectExpandableColumnPaths,
} from "./inspector-column-tree";

function makeCol(
  columnPath: string,
  overrides: Partial<InspectedColumn> = {}
): InspectedColumn {
  const parts = columnPath.split(".");
  return {
    columnPath,
    name: parts[parts.length - 1],
    depth: parts.length - 1,
    dataType: "STRING",
    formattedType: "STRING",
    mode: "NULLABLE",
    description: null,
    defaultValueExpression: null,
    collation: null,
    isPartitionColumn: false,
    partitionKind: null,
    clusterOrder: null,
    isRestricted: false,
    policyTags: [],
    isPrimaryKey: false,
    isForeignKey: false,
    ...overrides,
  };
}

const SAMPLE_SCHEMA: InspectedColumn[] = [
  makeCol("order_id", { dataType: "INT64", formattedType: "INT64", isPrimaryKey: true }),
  makeCol("customer", { dataType: "RECORD", formattedType: "STRUCT" }),
  makeCol("customer.id", { dataType: "INT64", formattedType: "INT64" }),
  makeCol("customer.ssn", {
    dataType: "STRING",
    formattedType: "STRING",
    isRestricted: true,
    policyTags: ["PII"],
  }),
  makeCol("customer.address", { dataType: "RECORD", formattedType: "STRUCT" }),
  makeCol("customer.address.city"),
  makeCol("customer.address.postal_code"),
  makeCol("created_at", {
    dataType: "TIMESTAMP",
    formattedType: "TIMESTAMP",
    isPartitionColumn: true,
  }),
];

describe("inspector-column-tree", () => {
  it("collapses STRUCT children by default and expands nested levels on demand", () => {
    const collapsed = buildInspectorColumnRows(SAMPLE_SCHEMA, {
      search: "",
      modeFilter: "all",
      expandedPaths: {},
      filterCollapsedPaths: {},
    });
    expect(collapsed.map((r) => r.column.columnPath)).toEqual([
      "order_id",
      "customer",
      "created_at",
    ]);
    expect(collapsed[1].hasChildren).toBe(true);
    expect(collapsed[1].childCount).toBe(3);

    const expandedCustomer = buildInspectorColumnRows(SAMPLE_SCHEMA, {
      search: "",
      modeFilter: "all",
      expandedPaths: { customer: true },
      filterCollapsedPaths: {},
    });
    expect(expandedCustomer.map((r) => r.column.columnPath)).toEqual([
      "order_id",
      "customer",
      "customer.id",
      "customer.ssn",
      "customer.address",
      "created_at",
    ]);

    const expandedDeep = buildInspectorColumnRows(SAMPLE_SCHEMA, {
      search: "",
      modeFilter: "all",
      expandedPaths: { customer: true, "customer.address": true },
      filterCollapsedPaths: {},
    });
    expect(expandedDeep.map((r) => r.column.columnPath)).toEqual(
      SAMPLE_SCHEMA.map((c) => c.columnPath)
    );
  });

  it("returns matched nested columns along with their parent STRUCT chain only", () => {
    const rows = buildInspectorColumnRows(SAMPLE_SCHEMA, {
      search: "postal_code",
      modeFilter: "all",
      expandedPaths: {},
      filterCollapsedPaths: {},
    });

    expect(rows.map((r) => r.column.columnPath)).toEqual([
      "customer",
      "customer.address",
      "customer.address.postal_code",
    ]);
    expect(rows.map((r) => r.isAncestorOnly)).toEqual([true, true, false]);
    expect(rows.map((r) => r.isDirectMatch)).toEqual([false, false, true]);
  });

  it("preserves parent hierarchy for restricted/keys mode filters and supports manual collapse", () => {
    const restricted = buildInspectorColumnRows(SAMPLE_SCHEMA, {
      search: "",
      modeFilter: "restricted",
      expandedPaths: {},
      filterCollapsedPaths: {},
    });
    expect(restricted.map((r) => r.column.columnPath)).toEqual([
      "customer",
      "customer.ssn",
    ]);

    const collapsedParent = buildInspectorColumnRows(SAMPLE_SCHEMA, {
      search: "",
      modeFilter: "restricted",
      expandedPaths: {},
      filterCollapsedPaths: { customer: true },
    });
    expect(collapsedParent.map((r) => r.column.columnPath)).toEqual([
      "customer",
    ]);
  });

  it("collects expandable STRUCT paths cleanly", () => {
    expect(collectExpandableColumnPaths(SAMPLE_SCHEMA)).toEqual([
      "customer",
      "customer.address",
    ]);
  });
});
