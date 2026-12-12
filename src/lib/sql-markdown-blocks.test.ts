import { describe, expect, it } from "vitest";
import {
  blockIntersectsLineRange,
  findMarkdownLinkAtPosition,
  findSqlMarkdownBlockAtOffset,
  findSqlMarkdownBlocks,
  findTaskCheckboxColumn,
  isOffsetInsideSqlMarkdown,
} from "./sql-markdown-blocks";

describe("sql-markdown-blocks", () => {
  it("parses multi-line and single-line standalone /*md ... */ blocks with line column offsets", () => {
    const sql = [
      "/*md",
      "# Header",
      "",
      "Body text",
      "*/",
      "SELECT 1;",
      "  /*md Quick inline note */",
      "SELECT 2;",
    ].join("\n");

    const blocks = findSqlMarkdownBlocks(sql);
    expect(blocks).toHaveLength(2);

    expect(blocks[0]).toMatchObject({
      id: "md-1-5",
      startLine: 1,
      endLine: 5,
      contentStartLine: 2,
      contentEndLine: 4,
      indentCols: 0,
      isSingleLine: false,
      markdown: "# Header\n\nBody text",
      markdownLineNumbers: [2, 3, 4],
      markdownLineColumnOffsets: [0, 0, 0],
    });

    expect(blocks[1]).toMatchObject({
      id: "md-7-7",
      startLine: 7,
      endLine: 7,
      contentStartLine: 7,
      contentEndLine: 7,
      indentCols: 2,
      isSingleLine: true,
      markdown: "Quick inline note",
      markdownLineNumbers: [7],
      markdownLineColumnOffsets: [7],
    });
  });

  it("dedents shared indentation inside CTEs while preserving line numbers and column offsets", () => {
    const sql = [
      "WITH base AS (",
      "  /*md",
      "  ### CTE Note",
      "  - Item A",
      "    - Nested B",
      "  */",
      "  SELECT 1 AS x",
      ")",
      "SELECT * FROM base;",
    ].join("\n");

    const blocks = findSqlMarkdownBlocks(sql);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].indentCols).toBe(2);
    expect(blocks[0].markdown).toBe("### CTE Note\n- Item A\n  - Nested B");
    expect(blocks[0].markdownLineNumbers).toEqual([3, 4, 5]);
    expect(blocks[0].markdownLineColumnOffsets).toEqual([2, 2, 2]);
  });

  it("ignores /*md inside strings, backticks, line comments, /*mdx, and mid-line SQL", () => {
    const sql = [
      "SELECT '/*md not markdown */' AS s1,",
      '  "/*md not markdown */" AS s2,',
      "  '''/*md not markdown */''' AS s3,",
      '  """/*md not markdown */""" AS s4,',
      "  `proj.ds./*md` AS col;",
      "-- /*md ignored line comment */",
      "# /*md ignored hash comment */",
      "/*mdx",
      "not markdown tag",
      "*/",
      "SELECT 1 /*md mid-line comment */ AS one;",
      "/*md",
      "Real block",
      "*/ trailing_identifier;",
    ].join("\n");

    const blocks = findSqlMarkdownBlocks(sql);
    expect(blocks).toHaveLength(0);
  });

  it("handles unclosed /*md safely while detecting offset inside for autocomplete", () => {
    const sql = "SELECT 1;\n/*md\n# Typing heading\n";
    expect(findSqlMarkdownBlocks(sql)).toHaveLength(0);
    expect(isOffsetInsideSqlMarkdown(sql, sql.length)).toBe(true);
    expect(isOffsetInsideSqlMarkdown(sql, 4)).toBe(false);
  });

  it("supports offset lookup and line range intersection helpers", () => {
    const sql = "SELECT 1;\n/*md\n# Title\n*/\nSELECT 2;\n";
    const blocks = findSqlMarkdownBlocks(sql);
    expect(blocks).toHaveLength(1);

    const insideOffset = sql.indexOf("Title");
    expect(findSqlMarkdownBlockAtOffset(sql, insideOffset)?.id).toBe("md-2-4");
    expect(findSqlMarkdownBlockAtOffset(sql, 2)).toBeNull();

    expect(blockIntersectsLineRange(blocks[0], 1, 1)).toBe(false);
    expect(blockIntersectsLineRange(blocks[0], 3, 3)).toBe(true);
    expect(blockIntersectsLineRange(blocks[0], 4, 5)).toBe(true);
    expect(blockIntersectsLineRange(blocks[0], 5, 5)).toBe(false);
  });

  it("detects safe markdown links inside /*md ... */ for Ctrl+Click", () => {
    const sql = [
      "/*md",
      "See [BigQuery Docs](https://cloud.google.com/bigquery) and [bad](javascript:alert(1)).",
      "*/",
      "SELECT '[Not MD](https://example.com)';",
    ].join("\n");

    const hit = findMarkdownLinkAtPosition(sql, 2, 10);
    expect(hit).not.toBeNull();
    expect(hit?.href).toBe("https://cloud.google.com/bigquery");

    expect(findMarkdownLinkAtPosition(sql, 2, 62)).toBeNull();
    expect(findMarkdownLinkAtPosition(sql, 4, 15)).toBeNull();
  });

  it("locates task checkbox columns for standard, indented, blockquote/callout, and single-line blocks", () => {
    expect(findTaskCheckboxColumn("- [ ] todo", 0)).toBe(4);
    expect(findTaskCheckboxColumn("    * [x] done", 2)).toBe(8);
    expect(findTaskCheckboxColumn("  > - [ ] note task", 2)).toBe(8);
    expect(findTaskCheckboxColumn("> > + [X] nested callout", 0)).toBe(8);
    expect(findTaskCheckboxColumn("- [ ]", 0)).toBe(4);

    const singleLine = "/*md - [ ] quick */";
    const singleBlocks = findSqlMarkdownBlocks(singleLine);
    expect(singleBlocks).toHaveLength(1);
    const singleCol = findTaskCheckboxColumn(
      singleLine,
      singleBlocks[0].markdownLineColumnOffsets[0]
    );
    expect(singleCol).toBe(9);
    expect(singleLine[singleCol! - 1]).toBe(" ");

    const indentedSingle = "  /*md - [x] quick */";
    const indBlocks = findSqlMarkdownBlocks(indentedSingle);
    expect(indBlocks).toHaveLength(1);
    const indCol = findTaskCheckboxColumn(
      indentedSingle,
      indBlocks[0].markdownLineColumnOffsets[0]
    );
    expect(indCol).toBe(11);
    expect(indentedSingle[indCol! - 1]).toBe("x");

    const singleEmpty = "/*md - [ ] */";
    const emptyBlocks = findSqlMarkdownBlocks(singleEmpty);
    const emptyCol = findTaskCheckboxColumn(
      singleEmpty,
      emptyBlocks[0].markdownLineColumnOffsets[0]
    );
    expect(emptyCol).toBe(9);

    expect(findTaskCheckboxColumn("- plain item", 0)).toBeNull();
    expect(findTaskCheckboxColumn("> [!NOTE]", 0)).toBeNull();
  });
});
