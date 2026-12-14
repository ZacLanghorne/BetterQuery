import { describe, expect, it } from "vitest";
import {
  decodeSeparatorInput,
  formatColumnNames,
  formatFilterLiteralForValue,
  formatSelectionAsMarkdown,
  formatSelectionAsTsv,
  formatStatNumber,
  formatStatPercent,
} from "./grid-tools";

describe("grid-tools", () => {
  it("decodes escaped separators correctly", () => {
    expect(decodeSeparatorInput(", ")).toBe(", ");
    expect(decodeSeparatorInput("\\n")).toBe("\n");
    expect(decodeSeparatorInput(",\\n")).toBe(",\n");
    expect(decodeSeparatorInput("\\t")).toBe("\t");
    expect(decodeSeparatorInput("\\r\\n")).toBe("\r\n");
    expect(decodeSeparatorInput("\\\\n")).toBe("\\n");
  });

  it("formats column names with custom separators and optional backticks", () => {
    const cols = ["user_id", "created_at", "total_amount"];
    expect(formatColumnNames(cols, ", ", false)).toBe(
      "user_id, created_at, total_amount"
    );
    expect(formatColumnNames(cols, "\n", true)).toBe(
      "`user_id`\n`created_at`\n`total_amount`"
    );
    expect(formatColumnNames(["a`b"], ",", true)).toBe("`a\\`b`");
    expect(formatColumnNames([], ", ")).toBe("");
  });

  it("formats calculation numbers cleanly", () => {
    expect(formatStatNumber(null)).toBe("—");
    expect(formatStatNumber(undefined)).toBe("—");
    expect(formatStatNumber(Number.NaN)).toBe("—");
    expect(formatStatNumber(12500)).toBe("12,500");
    expect(formatStatNumber(0.1 + 0.2)).toBe("0.3");
    expect(formatStatNumber(-42.125)).toBe("-42.125");
  });

  it("formats calculation percentages cleanly", () => {
    expect(formatStatPercent(null)).toBe("—");
    expect(formatStatPercent(undefined)).toBe("—");
    expect(formatStatPercent(Number.NaN)).toBe("—");
    expect(formatStatPercent(0)).toBe("0%");
    expect(formatStatPercent(100)).toBe("100%");
    expect(formatStatPercent(34.2849)).toBe("34.28%");
  });

  it("generates filter queries from cell values", () => {
    expect(formatFilterLiteralForValue(null)).toBe("null");
    expect(formatFilterLiteralForValue(undefined)).toBe("null");
    expect(formatFilterLiteralForValue(42)).toBe("=42");
    expect(formatFilterLiteralForValue("US-East")).toBe("=US-East");
    expect(formatFilterLiteralForValue({ k: 1 })).toBe('{"k":1}');
  });

  it("formats TSV selection values only by default and optionally with headers", () => {
    const headers = ["id", "address.city", "meta"];
    const rows = [
      [1, "Boston", { active: true }],
      [2, null, undefined],
    ];

    expect(formatSelectionAsTsv(headers, rows)).toBe(
      '1\tBoston\t{"active":true}\n2\t\t'
    );
    expect(formatSelectionAsTsv(headers, rows, false)).toBe(
      '1\tBoston\t{"active":true}\n2\t\t'
    );
    expect(formatSelectionAsTsv(["id"], [[42]], false)).toBe("42");

    expect(formatSelectionAsTsv(headers, rows, true)).toBe(
      'id\taddress.city\tmeta\n1\tBoston\t{"active":true}\n2\t\t'
    );
  });

  it("formats GFM markdown tables with padding, escaping, null safety, and 1-column support", () => {
    const md = formatSelectionAsMarkdown(
      ["id", "note", "meta"],
      [
        [1, "a|b\nc\r\nd", { k: 1 }],
        [2, null, undefined],
      ]
    );
    expect(md).toBe(
      [
        '| id  | note     | meta    |',
        '| --- | -------- | ------- |',
        '| 1   | a\\|b c d | {"k":1} |',
        '| 2   |          |         |',
      ].join("\n")
    );

    expect(formatSelectionAsMarkdown(["id"], [[1], [42]])).toBe(
      ["| id  |", "| --- |", "| 1   |", "| 42  |"].join("\n")
    );

    expect(formatSelectionAsMarkdown(["col_a", "col_b"], [])).toBe(
      ["| col_a | col_b |", "| ----- | ----- |"].join("\n")
    );

    expect(formatSelectionAsMarkdown([], [[1]])).toBe("");
  });
});
