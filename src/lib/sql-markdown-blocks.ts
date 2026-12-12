export interface SqlMarkdownBlock {
  /** Stable per-scan identifier, e.g. "md-1-8". */
  id: string;
  /** 1-based line number of the opening `/*md` line. */
  startLine: number;
  /** 1-based line number of the closing `*\/` line. */
  endLine: number;
  /** 0-based character offset of the opening `/*md`. */
  startOffset: number;
  /** 0-based character offset immediately after the closing `*\/`. */
  endOffset: number;
  /** 1-based first line where the user should type when editing this block. */
  contentStartLine: number;
  /** 1-based last content line. */
  contentEndLine: number;
  /** Leading horizontal whitespace length before `/*md` on `startLine`. */
  indentCols: number;
  /** True when `/*md` and `*\/` are on the same line. */
  isSingleLine: boolean;
  /** Exact raw substring `sql.slice(startOffset, endOffset)` including delimiters. */
  rawBlock: string;
  /** Dedented Markdown body extracted from inside the block. */
  markdown: string;
  /** Parallel 1-based model line numbers for each `\n`-split line in `markdown`. */
  markdownLineNumbers: number[];
  /** Parallel 0-based character offsets on each real model line where `markdown` line begins. */
  markdownLineColumnOffsets: number[];
}

export interface MarkdownLinkHit {
  label: string;
  href: string;
  startColumn: number;
  endColumn: number;
}

function buildLineStarts(sql: string): number[] {
  const starts: number[] = [0];
  for (let i = 0; i < sql.length; i++) {
    if (sql.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

function lineNumberAtOffset(lineStarts: number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid] <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Math.max(1, hi + 1);
}

function isHorizontalWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t";
}

function isMdTagBoundary(
  ch: string | undefined,
  next: string | undefined
): boolean {
  if (ch === undefined) return true;
  if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") return true;
  return ch === "*" && next === "/";
}

function onlyHorizontalWsBetween(
  sql: string,
  from: number,
  to: number
): boolean {
  for (let i = from; i < to; i++) {
    if (!isHorizontalWhitespace(sql[i])) return false;
  }
  return true;
}

function findLineEndOffset(sql: string, from: number): number {
  let i = from;
  while (i < sql.length && sql[i] !== "\n" && sql[i] !== "\r") {
    i += 1;
  }
  return i;
}

function isSafeLinkHref(raw: string): boolean {
  const trimmed = raw.trim().toLowerCase();
  return (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("mailto:")
  );
}

function extractBlockContent(
  rawInner: string,
  startLine: number,
  endLine: number,
  openLineColOffset: number
): {
  markdown: string;
  markdownLineNumbers: number[];
  markdownLineColumnOffsets: number[];
  contentStartLine: number;
  contentEndLine: number;
} {
  if (startLine === endLine) {
    const leadingWsMatch = /^\s*/.exec(rawInner);
    const leadingWs = leadingWsMatch ? leadingWsMatch[0].length : 0;
    const trimmed = rawInner.trim();
    return {
      markdown: trimmed,
      markdownLineNumbers: [startLine],
      markdownLineColumnOffsets: [openLineColOffset + 4 + leadingWs],
      contentStartLine: startLine,
      contentEndLine: startLine,
    };
  }

  const normalized = rawInner.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rawLines = normalized.split("\n");
  let firstIdx = 0;
  let lastIdx = rawLines.length - 1;

  // Drop empty opening line right after `/*md`
  if (firstIdx <= lastIdx && rawLines[firstIdx].trim() === "") {
    firstIdx += 1;
  }
  // Drop empty closing line right before `*/`
  if (lastIdx >= firstIdx && rawLines[lastIdx].trim() === "") {
    lastIdx -= 1;
  }

  if (firstIdx > lastIdx) {
    const fallbackLine = Math.min(endLine, startLine + 1);
    return {
      markdown: "",
      markdownLineNumbers: [fallbackLine],
      markdownLineColumnOffsets: [
        fallbackLine === startLine ? openLineColOffset + 4 : 0,
      ],
      contentStartLine: fallbackLine,
      contentEndLine: fallbackLine,
    };
  }

  const slice = rawLines.slice(firstIdx, lastIdx + 1);
  const lineNumbers = slice.map((_, idx) => startLine + firstIdx + idx);

  let minIndent = Number.POSITIVE_INFINITY;
  for (const line of slice) {
    if (line.trim() === "") continue;
    const match = /^[ \t]*/.exec(line);
    const indentLen = match ? match[0].length : 0;
    if (indentLen < minIndent) minIndent = indentLen;
  }
  const dedent = Number.isFinite(minIndent) ? minIndent : 0;

  const dedentedLines: string[] = [];
  const lineColumnOffsets: number[] = [];

  for (let idx = 0; idx < slice.length; idx++) {
    const line = slice[idx];
    const isOpeningLine = firstIdx + idx === 0;
    if (line.trim() === "") {
      dedentedLines.push("");
      lineColumnOffsets.push(isOpeningLine ? openLineColOffset + 4 : 0);
    } else {
      const removed = Math.min(dedent, line.length);
      dedentedLines.push(line.slice(removed));
      lineColumnOffsets.push(
        (isOpeningLine ? openLineColOffset + 4 : 0) + removed
      );
    }
  }

  return {
    markdown: dedentedLines.join("\n"),
    markdownLineNumbers: lineNumbers,
    markdownLineColumnOffsets: lineColumnOffsets,
    contentStartLine: lineNumbers[0],
    contentEndLine: lineNumbers[lineNumbers.length - 1],
  };
}

interface ScanResult {
  blocks: SqlMarkdownBlock[];
  unclosedStartOffset: number | null;
}

function scanSqlMarkdown(sql: string): ScanResult {
  const blocks: SqlMarkdownBlock[] = [];
  const lineStarts = buildLineStarts(sql);
  const len = sql.length;
  let i = 0;
  let unclosedStartOffset: number | null = null;

  while (i < len) {
    const ch = sql[i];
    const next = i + 1 < len ? sql[i + 1] : "";

    // Line comments: -- or #
    if ((ch === "-" && next === "-") || ch === "#") {
      i += ch === "#" ? 1 : 2;
      while (i < len && sql[i] !== "\n") i += 1;
      continue;
    }

    // Triple-quoted strings: '''...''' or """..."""
    if (
      (ch === "'" || ch === '"') &&
      sql[i + 1] === ch &&
      sql[i + 2] === ch
    ) {
      const quote = ch;
      i += 3;
      while (i < len) {
        if (sql[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (
          sql[i] === quote &&
          sql[i + 1] === quote &&
          sql[i + 2] === quote
        ) {
          i += 3;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Single-quoted, double-quoted strings, or backtick identifiers
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      i += 1;
      while (i < len) {
        if (sql[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (sql[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Block comment: /* ... */
    if (ch === "/" && next === "*") {
      const blockStartOffset = i;
      const isMdPrefix =
        i + 3 < len &&
        (sql[i + 2] === "m" || sql[i + 2] === "M") &&
        (sql[i + 3] === "d" || sql[i + 3] === "D") &&
        isMdTagBoundary(sql[i + 4], sql[i + 5]);

      const startLine = lineNumberAtOffset(lineStarts, blockStartOffset);
      const startLineOffset = lineStarts[startLine - 1];
      const leadingOnlyWs = onlyHorizontalWsBetween(
        sql,
        startLineOffset,
        blockStartOffset
      );

      const closeIdx = sql.indexOf("*/", i + 2);
      if (closeIdx === -1) {
        if (isMdPrefix && leadingOnlyWs) {
          unclosedStartOffset = blockStartOffset;
        }
        break;
      }

      const endOffset = closeIdx + 2;
      if (isMdPrefix && leadingOnlyWs) {
        const endLine = lineNumberAtOffset(lineStarts, closeIdx);
        const endLineEnd = findLineEndOffset(sql, endOffset);
        const trailingOnlyWs = onlyHorizontalWsBetween(sql, endOffset, endLineEnd);

        if (trailingOnlyWs) {
          const indentCols = blockStartOffset - startLineOffset;
          const rawInner = sql.slice(blockStartOffset + 4, closeIdx);
          const extracted = extractBlockContent(
            rawInner,
            startLine,
            endLine,
            indentCols
          );
          blocks.push({
            id: `md-${startLine}-${endLine}`,
            startLine,
            endLine,
            startOffset: blockStartOffset,
            endOffset,
            contentStartLine: extracted.contentStartLine,
            contentEndLine: extracted.contentEndLine,
            indentCols,
            isSingleLine: startLine === endLine,
            rawBlock: sql.slice(blockStartOffset, endOffset),
            markdown: extracted.markdown,
            markdownLineNumbers: extracted.markdownLineNumbers,
            markdownLineColumnOffsets: extracted.markdownLineColumnOffsets,
          });
        }
      }

      i = endOffset;
      continue;
    }

    i += 1;
  }

  return { blocks, unclosedStartOffset };
}

/**
 * Finds all standalone `/*md ... *\/` Markdown comment blocks in a BigQuery SQL script.
 */
export function findSqlMarkdownBlocks(sql: string): SqlMarkdownBlock[] {
  if (
    !sql ||
    (!sql.includes("/*md") &&
      !sql.includes("/*MD") &&
      !sql.includes("/*Md") &&
      !sql.includes("/*mD"))
  ) {
    return [];
  }
  return scanSqlMarkdown(sql).blocks;
}

/**
 * Returns the standalone `/*md ... *\/` block containing `offset`, or null.
 */
export function findSqlMarkdownBlockAtOffset(
  sql: string,
  offset: number
): SqlMarkdownBlock | null {
  const blocks = findSqlMarkdownBlocks(sql);
  for (const block of blocks) {
    if (offset >= block.startOffset && offset <= block.endOffset) {
      return block;
    }
  }
  return null;
}

/**
 * Returns true if `offset` lies inside a standalone `/*md ... *\/` block
 * (including an unclosed `/*md` block currently being typed at the end of a script).
 */
export function isOffsetInsideSqlMarkdown(sql: string, offset: number): boolean {
  if (!sql) return false;
  const { blocks, unclosedStartOffset } = scanSqlMarkdown(sql);
  for (const block of blocks) {
    if (offset > block.startOffset && offset < block.endOffset) {
      return true;
    }
  }
  if (unclosedStartOffset !== null && offset > unclosedStartOffset) {
    return true;
  }
  return false;
}

/**
 * Returns true if `block` overlaps `[startLine, endLine]` (inclusive, 1-based).
 */
export function blockIntersectsLineRange(
  block: SqlMarkdownBlock,
  startLine: number,
  endLine: number
): boolean {
  return block.startLine <= endLine && block.endLine >= startLine;
}

/**
 * Finds a safe `[label](href)` Markdown link under `(lineNumber, column)` inside a `/*md ... *\/` block.
 */
export function findMarkdownLinkAtPosition(
  sql: string,
  lineNumber: number,
  column: number
): MarkdownLinkHit | null {
  const blocks = findSqlMarkdownBlocks(sql);
  const block = blocks.find(
    (b) => lineNumber >= b.startLine && lineNumber <= b.endLine
  );
  if (!block) return null;

  const lineText = sql.split(/\r?\n/)[lineNumber - 1];
  if (!lineText) return null;

  const re = /\[([^\]]+)\]\(([^)\s]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(lineText)) !== null) {
    const label = match[1];
    const href = match[2].trim();
    if (!isSafeLinkHref(href)) continue;
    const startColumn = match.index + 1;
    const endColumn = match.index + match[0].length + 1;
    if (column >= startColumn && column <= endColumn) {
      return { label, href, startColumn, endColumn };
    }
  }
  return null;
}

/**
 * Finds the 1-based Monaco column of the checkbox character (` ` / `x` / `X`)
 * for a task list line starting at `markdownColOffset`. Supports optional blockquote
 * prefixes (`> `) and single-line closing delimiters (`*\/`).
 */
export function findTaskCheckboxColumn(
  rawLine: string,
  markdownColOffset: number
): number | null {
  const safeOffset = Math.max(0, Math.min(rawLine.length, markdownColOffset));
  const slice = rawLine.slice(safeOffset);
  const match =
    /^((?:\s*>\s*)*\s*[-*+]\s+\[)([ xX])(\](?:\s+.*|\s*\*\/.*|\s*$))/.exec(
      slice
    );
  if (!match) return null;
  return safeOffset + match[1].length + 1;
}
