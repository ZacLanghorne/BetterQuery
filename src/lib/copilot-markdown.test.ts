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
    expect(emNodes[0].kind === "em" ? emNodes[0].children[0] : null).toEqual({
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
});
