import { describe, expect, it } from "vitest";
import { parseInlineMarkdown, parseMarkdownBlocks } from "./copilot-markdown";

describe("copilot-markdown", () => {
  it("parses headings, lists, blockquotes, hr, and tables", () => {
    const md = [
      "# Query Summary",
      "### Breakdown",
      "Use **partition filtering** and *projection* pruning.",
      "",
      "- Keep `row_label`",
      "- Exclude `col_int64`",
      "",
      "1. Step one",
      "2. Step two",
      "",
      "> Cost drops from ~~$5.00~~ to **$0.25**.",
      "",
      "---",
      "",
      "| Column | Purpose |",
      "| --- | --- |",
      "| `id` | Primary key |",
      "| `created_at` | Partition column |",
    ].join("\n");

    const blocks = parseMarkdownBlocks(md);
    expect(blocks.map((b) => b.kind)).toEqual([
      "heading",
      "heading",
      "paragraph",
      "ul",
      "ol",
      "blockquote",
      "hr",
      "table",
    ]);

    const table = blocks[7];
    expect(table.kind).toBe("table");
    if (table.kind === "table") {
      expect(table.headers).toHaveLength(2);
      expect(table.rows).toHaveLength(2);
    }
  });

  it("preserves snake_case SQL identifiers without turning underscores into italics", () => {
    const nodes = parseInlineMarkdown(
      "Filter by row_label and col_int64 using _PARTITIONDATE but emphasize _this note_."
    );
    const emNodes = nodes.filter((n) => n.kind === "em");
    expect(emNodes).toHaveLength(1);
    expect(emNodes[0].kind === "em" ? emNodes[0].children[0] : null).toMatchObject({
      kind: "text",
      text: "this note",
    });
    const combinedText = nodes
      .filter((n) => n.kind === "text")
      .map((n) => (n.kind === "text" ? n.text : ""))
      .join("");
    expect(combinedText).toContain("row_label");
    expect(combinedText).toContain("col_int64");
    expect(combinedText).toContain("_PARTITIONDATE");
  });

  it("accepts safe http/https links and leaves unsafe schemes as plain text", () => {
    const safe = parseInlineMarkdown(
      "See [BigQuery Docs](https://cloud.google.com/bigquery) for details."
    );
    expect(safe.some((n) => n.kind === "link")).toBe(true);

    const unsafe = parseInlineMarkdown(
      "Do not run [bad link](javascript:alert(1))."
    );
    expect(unsafe.some((n) => n.kind === "link")).toBe(false);
  });

  it("handles unclosed streaming markdown tokens cleanly", () => {
    const partial = parseMarkdownBlocks(
      "Working on **bold heading without close and `partial_code"
    );
    expect(partial).toHaveLength(1);
    expect(partial[0].kind).toBe("paragraph");
  });

  it("parses fenced code blocks, task lists with lineIndex, and GitHub callouts", () => {
    const md = [
      "> [!NOTE]",
      "> Check partition date first.",
      "",
      "- [x] Validate schema",
      "- [ ] Verify row count",
      "",
      "```sql",
      "SELECT 1 AS ok;",
      "```",
    ].join("\n");

    const blocks = parseMarkdownBlocks(md);
    expect(blocks.map((b) => b.kind)).toEqual([
      "callout",
      "task_list",
      "code_block",
    ]);

    if (blocks[0].kind === "callout") {
      expect(blocks[0].variant).toBe("note");
      expect(blocks[0].blocks).toHaveLength(1);
    }
    if (blocks[1].kind === "task_list") {
      expect(blocks[1].items).toHaveLength(2);
      expect(blocks[1].items[0]).toMatchObject({ checked: true, lineIndex: 3 });
      expect(blocks[1].items[1]).toMatchObject({ checked: false, lineIndex: 4 });
    }
    if (blocks[2].kind === "code_block") {
      expect(blocks[2].language).toBe("sql");
      expect(blocks[2].code).toBe("SELECT 1 AS ok;");
      expect(blocks[2].lines).toEqual([
        { lineIndex: 7, colStart: 0, text: "SELECT 1 AS ok;" },
      ]);
    }
  });

  it("tracks exact lineIndex, colStart/colEnd, and inline sourceOffsets for click-to-cursor", () => {
    const md = [
      "## Revenue",
      "Check **total** `col_a` [Docs](https://example.com)",
      "",
      "> [!NOTE]",
      "> Verify `table_x` first.",
      "",
      "| Col A | Empty | Col C |",
      "| --- | --- | --- |",
      "| `val_1` |   | third |",
    ].join("\n");

    const blocks = parseMarkdownBlocks(md);
    expect(blocks.map((b) => b.kind)).toEqual([
      "heading",
      "paragraph",
      "callout",
      "table",
    ]);

    const heading = blocks[0];
    if (heading.kind === "heading") {
      expect(heading).toMatchObject({ lineIndex: 0, colStart: 3, colEnd: 10 });
    }

    const para = blocks[1];
    if (para.kind === "paragraph") {
      expect(para.lines[0]).toMatchObject({
        lineIndex: 1,
        colStart: 0,
        colEnd: 51,
      });
      const codeNode = para.lines[0].nodes.find((n) => n.kind === "code");
      expect(codeNode).toMatchObject({ text: "col_a", sourceOffset: 17 });
      const linkNode = para.lines[0].nodes.find((n) => n.kind === "link");
      expect(linkNode).toMatchObject({ label: "Docs", sourceOffset: 25 });
    }

    const callout = blocks[2];
    if (callout.kind === "callout" && callout.blocks[0].kind === "paragraph") {
      expect(callout.blocks[0].lines[0]).toMatchObject({
        lineIndex: 4,
        colStart: 2,
      });
    }

    const table = blocks[3];
    if (table.kind === "table") {
      expect(table.headers[0]).toMatchObject({
        lineIndex: 6,
        colStart: 2,
        colEnd: 7,
      });
      expect(table.rows[0][0]).toMatchObject({
        lineIndex: 8,
        colStart: 2,
        colEnd: 9,
      });
      // Empty cell lands inside the middle cell
      expect(table.rows[0][1].lineIndex).toBe(8);
      expect(table.rows[0][1].colStart).toBe(table.rows[0][1].colEnd);
      expect(table.rows[0][1].colStart).toBeGreaterThan(10);
      expect(table.rows[0][1].colStart).toBeLessThan(14);
      expect(table.rows[0][2]).toMatchObject({
        lineIndex: 8,
        colStart: 16,
        colEnd: 21,
      });
    }
  });

  it("parses 1-column GFM tables and preserves cells with escaped pipes without breaking hr", () => {
    const md = [
      "| only_col |",
      "| -------- |",
      "| value    |",
      "",
      "---",
      "",
      "| col_a | col_b |",
      "| ----- | ----- |",
      "| x\\|y  | ok    |",
    ].join("\n");

    const blocks = parseMarkdownBlocks(md);
    expect(blocks.map((b) => b.kind)).toEqual(["table", "hr", "table"]);

    const single = blocks[0];
    if (single.kind === "table") {
      expect(single.headers).toHaveLength(1);
      expect(single.rows).toHaveLength(1);
    }

    const escaped = blocks[2];
    if (escaped.kind === "table") {
      expect(escaped.headers).toHaveLength(2);
      expect(escaped.rows[0]).toHaveLength(2);
      expect(
        escaped.rows[0][0].nodes.map((n) => ("text" in n ? n.text : "")).join("")
      ).toBe("x|y");
    }
  });
});
