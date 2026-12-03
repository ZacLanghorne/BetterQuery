import { describe, expect, it } from "vitest";
import {
  buildColumnSelectQuery,
  buildSelectQueryForResource,
  clampMenuPosition,
  clampSubmenuPosition,
  formatCellValueAsSqlLiteral,
  formatCellValueForClipboard,
  shouldDismissOnScroll,
} from "./context-menu-utils";

describe("clampMenuPosition", () => {
  it("keeps coordinates unchanged when menu fits within viewport", () => {
    expect(clampMenuPosition(120, 80, 200, 180, 1280, 800)).toEqual({
      left: 120,
      top: 80,
    });
  });

  it("flips left and up when overflowing right and bottom edges", () => {
    expect(clampMenuPosition(1200, 760, 220, 240, 1280, 800)).toEqual({
      left: 980,
      top: 520,
    });
  });

  it("never positions menu above or left of viewport padding", () => {
    expect(clampMenuPosition(4, 2, 220, 240, 200, 200)).toEqual({
      left: 8,
      top: 8,
    });
  });
});

describe("clampSubmenuPosition", () => {
  it("opens to the right when room exists and flips left on right-edge overflow", () => {
    expect(
      clampSubmenuPosition({ left: 100, right: 300, top: 150 }, 180, 120, 1280, 800)
    ).toEqual({
      left: 298,
      top: 146,
    });

    expect(
      clampSubmenuPosition({ left: 1050, right: 1250, top: 150 }, 180, 120, 1280, 800)
    ).toEqual({
      left: 872,
      top: 146,
    });
  });
});

describe("SQL builders", () => {
  it("builds SELECT * queries for tables and views and call queries for routines", () => {
    expect(
      buildSelectQueryForResource("proj", "ds", "events", "TABLE")
    ).toBe("SELECT *\nFROM `proj.ds.events`\nLIMIT 100;\n");

    expect(
      buildSelectQueryForResource("proj", "ds", "v_events", "VIEW", 50)
    ).toBe("SELECT *\nFROM `proj.ds.v_events`\nLIMIT 50;\n");

    expect(
      buildSelectQueryForResource("proj", "ds", "fn_norm", "ROUTINE")
    ).toBe("SELECT `proj.ds.fn_norm`();\n");
  });

  it("builds column-specific SELECT query", () => {
    expect(
      buildColumnSelectQuery("`proj.ds.events`", "user.email", 25)
    ).toBe("SELECT\n  user.email\nFROM `proj.ds.events`\nLIMIT 25;\n");
  });
});

describe("cell value formatters", () => {
  it("formats cell values for clipboard copy", () => {
    expect(formatCellValueForClipboard(null)).toBe("");
    expect(formatCellValueForClipboard(undefined)).toBe("");
    expect(formatCellValueForClipboard(42)).toBe("42");
    expect(formatCellValueForClipboard("hello")).toBe("hello");
    expect(formatCellValueForClipboard({ a: 1 })).toBe('{\n  "a": 1\n}');
  });

  it("formats cell values as BigQuery SQL literals", () => {
    expect(formatCellValueAsSqlLiteral(null, "STRING")).toBe("NULL");
    expect(formatCellValueAsSqlLiteral(true, "BOOL")).toBe("TRUE");
    expect(formatCellValueAsSqlLiteral(false, "BOOL")).toBe("FALSE");
    expect(formatCellValueAsSqlLiteral(123, "INT64")).toBe("123");
    expect(formatCellValueAsSqlLiteral("45.67", "NUMERIC")).toBe("45.67");
    expect(formatCellValueAsSqlLiteral("O'Reilly\\db", "STRING")).toBe(
      "'O\\'Reilly\\\\db'"
    );
    expect(formatCellValueAsSqlLiteral({ k: "v" }, "JSON")).toBe(
      "JSON '{\"k\":\"v\"}'"
    );
  });
});

describe("shouldDismissOnScroll", () => {
  it("ignores scrolling inside the menu, within grace window, or from textarea/input", () => {
    expect(shouldDismissOnScroll(true, "DIV", 500)).toBe(false);
    expect(shouldDismissOnScroll(false, "DIV", 40)).toBe(false);
    expect(shouldDismissOnScroll(false, "TEXTAREA", 500)).toBe(false);
    expect(shouldDismissOnScroll(false, "input", 500)).toBe(false);
  });

  it("dismisses on external container scroll after grace window", () => {
    expect(shouldDismissOnScroll(false, "DIV", 200)).toBe(true);
    expect(shouldDismissOnScroll(false, null, 200)).toBe(true);
  });
});
