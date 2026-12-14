export type MarkdownInlineNode =
  | { kind: "text"; text: string; sourceOffset: number }
  | { kind: "code"; text: string; sourceOffset: number }
  | { kind: "strong"; sourceOffset: number; children: MarkdownInlineNode[] }
  | { kind: "em"; sourceOffset: number; children: MarkdownInlineNode[] }
  | { kind: "del"; sourceOffset: number; children: MarkdownInlineNode[] }
  | { kind: "link"; label: string; href: string; sourceOffset: number };

export interface MarkdownLineSpan {
  lineIndex: number;
  colStart: number;
  colEnd: number;
  nodes: MarkdownInlineNode[];
}

export interface MarkdownCodeLine {
  lineIndex: number;
  colStart: number;
  text: string;
}

export type MarkdownCalloutVariant =
  | "note"
  | "tip"
  | "important"
  | "warning"
  | "caution";

export type MarkdownBlockNode =
  | {
      kind: "heading";
      level: 1 | 2 | 3 | 4 | 5 | 6;
      lineIndex: number;
      colStart: number;
      colEnd: number;
      children: MarkdownInlineNode[];
    }
  | { kind: "paragraph"; lines: MarkdownLineSpan[] }
  | { kind: "ul"; items: MarkdownLineSpan[] }
  | { kind: "ol"; start: number; items: MarkdownLineSpan[] }
  | {
      kind: "task_list";
      items: {
        checked: boolean;
        lineIndex: number;
        colStart: number;
        colEnd: number;
        children: MarkdownInlineNode[];
      }[];
    }
  | {
      kind: "code_block";
      language: string;
      code: string;
      lines: MarkdownCodeLine[];
    }
  | { kind: "blockquote"; blocks: MarkdownBlockNode[] }
  | { kind: "callout"; variant: MarkdownCalloutVariant; blocks: MarkdownBlockNode[] }
  | { kind: "hr"; lineIndex: number }
  | {
      kind: "table";
      headers: MarkdownLineSpan[];
      rows: MarkdownLineSpan[][];
    };

function isWordChar(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z0-9]/.test(ch));
}

function isSafeLinkHref(raw: string): boolean {
  const trimmed = raw.trim().toLowerCase();
  return (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("mailto:")
  );
}

/**
 * Parses inline markdown (`code`, [links](url), ***strong-em***, **bold**, __bold__,
 * ~~strike~~, *em*, and _em_) while preserving snake_case SQL identifiers verbatim
 * and recording exact 0-based `sourceOffset` positions in the input string.
 */
export function parseInlineMarkdown(
  text: string,
  baseOffset = 0
): MarkdownInlineNode[] {
  if (!text) return [];
  const out: MarkdownInlineNode[] = [];
  let buf = "";
  let bufStart = 0;
  let i = 0;

  const appendChar = (ch: string, pos: number) => {
    if (!buf) bufStart = pos;
    buf += ch;
  };

  const flushText = () => {
    if (buf) {
      out.push({ kind: "text", text: buf, sourceOffset: baseOffset + bufStart });
      buf = "";
    }
  };

  while (i < text.length) {
    const ch = text[i];

    // 1. Escaped punctuation (e.g. \* \_ \`)
    if (
      ch === "\\" &&
      i + 1 < text.length &&
      /[\\`*_{}[\]()#+\-.!~|]/.test(text[i + 1])
    ) {
      flushText();
      out.push({
        kind: "text",
        text: text[i + 1],
        sourceOffset: baseOffset + i + 1,
      });
      i += 2;
      continue;
    }

    // 2. Inline code `...`
    if (ch === "`") {
      const close = text.indexOf("`", i + 1);
      if (close > i + 1) {
        flushText();
        out.push({
          kind: "code",
          text: text.slice(i + 1, close),
          sourceOffset: baseOffset + i + 1,
        });
        i = close + 1;
        continue;
      }
      appendChar(ch, i);
      i += 1;
      continue;
    }

    // 3. Links [label](url)
    if (ch === "[") {
      const closeBracket = text.indexOf("]", i + 1);
      if (closeBracket > i + 1 && text[closeBracket + 1] === "(") {
        const closeParen = text.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = text.slice(i + 1, closeBracket);
          const href = text.slice(closeBracket + 2, closeParen).trim();
          if (isSafeLinkHref(href)) {
            flushText();
            out.push({
              kind: "link",
              label,
              href,
              sourceOffset: baseOffset + i + 1,
            });
            i = closeParen + 1;
            continue;
          }
        }
      }
      appendChar(ch, i);
      i += 1;
      continue;
    }

    // 4. Bold + italic ***...***
    if (text.startsWith("***", i)) {
      const close = text.indexOf("***", i + 3);
      if (close > i + 3) {
        flushText();
        out.push({
          kind: "strong",
          sourceOffset: baseOffset + i,
          children: [
            {
              kind: "em",
              sourceOffset: baseOffset + i + 3,
              children: parseInlineMarkdown(
                text.slice(i + 3, close),
                baseOffset + i + 3
              ),
            },
          ],
        });
        i = close + 3;
        continue;
      }
    }

    // 5. Bold **...** or __...__ (when not bounded inside identifier)
    if (text.startsWith("**", i)) {
      const close = text.indexOf("**", i + 2);
      if (close > i + 2 && !/\s/.test(text[i + 2])) {
        flushText();
        out.push({
          kind: "strong",
          sourceOffset: baseOffset + i,
          children: parseInlineMarkdown(
            text.slice(i + 2, close),
            baseOffset + i + 2
          ),
        });
        i = close + 2;
        continue;
      }
    }
    if (text.startsWith("__", i) && !isWordChar(text[i - 1])) {
      const close = text.indexOf("__", i + 2);
      if (
        close > i + 2 &&
        !isWordChar(text[close + 2]) &&
        !/\s/.test(text[i + 2])
      ) {
        flushText();
        out.push({
          kind: "strong",
          sourceOffset: baseOffset + i,
          children: parseInlineMarkdown(
            text.slice(i + 2, close),
            baseOffset + i + 2
          ),
        });
        i = close + 2;
        continue;
      }
    }

    // 6. Strikethrough ~~...~~
    if (text.startsWith("~~", i)) {
      const close = text.indexOf("~~", i + 2);
      if (close > i + 2 && !/\s/.test(text[i + 2])) {
        flushText();
        out.push({
          kind: "del",
          sourceOffset: baseOffset + i,
          children: parseInlineMarkdown(
            text.slice(i + 2, close),
            baseOffset + i + 2
          ),
        });
        i = close + 2;
        continue;
      }
    }

    // 7. Italic *...* (no whitespace right inside markers)
    if (
      ch === "*" &&
      i + 1 < text.length &&
      !/\s/.test(text[i + 1]) &&
      text[i + 1] !== "*"
    ) {
      let close = text.indexOf("*", i + 1);
      while (close !== -1) {
        if (
          close > i + 1 &&
          text[close - 1] !== "*" &&
          text[close + 1] !== "*" &&
          !/\s/.test(text[close - 1])
        ) {
          break;
        }
        close = text.indexOf("*", close + 1);
      }
      if (close > i + 1) {
        flushText();
        out.push({
          kind: "em",
          sourceOffset: baseOffset + i,
          children: parseInlineMarkdown(
            text.slice(i + 1, close),
            baseOffset + i + 1
          ),
        });
        i = close + 1;
        continue;
      }
    }

    // 8. Italic _..._ ONLY when standalone (never inside SQL identifiers like row_label)
    if (
      ch === "_" &&
      !isWordChar(text[i - 1]) &&
      i + 1 < text.length &&
      !/\s/.test(text[i + 1]) &&
      text[i + 1] !== "_"
    ) {
      let depth = 1;
      let j = i + 1;
      let close = -1;
      while (j < text.length) {
        if (text[j] === "`") {
          const endCode = text.indexOf("`", j + 1);
          if (endCode !== -1) {
            j = endCode + 1;
            continue;
          }
        }
        if (text[j] === "_") {
          const canClose =
            text[j - 1] !== "_" &&
            text[j + 1] !== "_" &&
            !/\s/.test(text[j - 1]) &&
            !isWordChar(text[j + 1]);
          const canOpen =
            text[j - 1] !== "_" &&
            text[j + 1] !== "_" &&
            !isWordChar(text[j - 1]) &&
            j + 1 < text.length &&
            !/\s/.test(text[j + 1]);
          if (canClose) {
            depth -= 1;
            if (depth === 0) {
              close = j;
              break;
            }
          } else if (canOpen) {
            depth += 1;
          }
        }
        j += 1;
      }
      if (close > i + 1) {
        flushText();
        out.push({
          kind: "em",
          sourceOffset: baseOffset + i,
          children: parseInlineMarkdown(
            text.slice(i + 1, close),
            baseOffset + i + 1
          ),
        });
        i = close + 1;
        continue;
      }
    }

    appendChar(ch, i);
    i += 1;
  }

  flushText();
  return out;
}

const HEADING_LINE_RE = /^(\s*#{1,6}\s+)(.+?)\s*$/;
const HR_RE = /^(?:\s*[-*_]\s*){3,}$/;
const FENCE_OPEN_RE = /^\s*```([^\s`]*)\s*$/;
const FENCE_CLOSE_RE = /^\s*```\s*$/;
const TASK_LINE_RE = /^(\s*[-*+]\s+\[([ xX])\]\s+)(.+?)\s*$/;
const UL_LINE_RE = /^(\s*[-*+]\s+)(.+?)\s*$/;
const OL_LINE_RE = /^(\s*(\d+)\.\s+)(.+?)\s*$/;
const QUOTE_LINE_RE = /^(\s*>\s?)(.*)$/;
const CALLOUT_TAG_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i;
const TABLE_SEP_RE =
  /^\s*(?:\|\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\||\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?)\s*$/;

function splitTableRowWithOffsets(
  line: string,
  lineIndex: number,
  baseColOffset: number
): MarkdownLineSpan[] {
  let innerStart = 0;
  let innerEnd = line.length;
  while (innerStart < innerEnd && /\s/.test(line[innerStart])) innerStart += 1;
  while (innerEnd > innerStart && /\s/.test(line[innerEnd - 1])) innerEnd -= 1;
  if (line[innerStart] === "|") innerStart += 1;
  if (
    innerEnd > innerStart &&
    line[innerEnd - 1] === "|" &&
    (innerEnd - 2 < innerStart || line[innerEnd - 2] !== "\\")
  ) {
    innerEnd -= 1;
  }

  const cells: MarkdownLineSpan[] = [];
  let segStart = innerStart;

  const pushSegment = (start: number, end: number) => {
    let trimStart = start;
    let trimEnd = end;
    while (trimStart < trimEnd && /\s/.test(line[trimStart])) trimStart += 1;
    while (trimEnd > trimStart && /\s/.test(line[trimEnd - 1])) trimEnd -= 1;

    if (trimStart === trimEnd) {
      const mid = start < end ? Math.floor((start + end) / 2) : start;
      const col = baseColOffset + mid;
      cells.push({
        lineIndex,
        colStart: col,
        colEnd: col,
        nodes: [],
      });
      return;
    }

    const rawCell = line.slice(trimStart, trimEnd);
    cells.push({
      lineIndex,
      colStart: baseColOffset + trimStart,
      colEnd: baseColOffset + trimEnd,
      nodes: parseInlineMarkdown(rawCell, 0),
    });
  };

  for (let i = innerStart; i < innerEnd; i++) {
    if (line[i] === "\\" && i + 1 < innerEnd && line[i + 1] === "|") {
      i += 1;
      continue;
    }
    if (line[i] === "|") {
      pushSegment(segStart, i);
      segStart = i + 1;
    }
  }
  pushSegment(segStart, innerEnd);
  return cells;
}

function isTableRowCandidate(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  if (trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.length >= 2) {
    return true;
  }
  return splitTableRowWithOffsets(line, 0, 0).length >= 2;
}

function isBlockStarter(lines: string[], idx: number): boolean {
  const line = lines[idx];
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (FENCE_OPEN_RE.test(line)) return true;
  if (HEADING_LINE_RE.test(line)) return true;
  if (HR_RE.test(trimmed)) return true;
  if (trimmed.startsWith(">")) return true;
  if (TASK_LINE_RE.test(line)) return true;
  if (UL_LINE_RE.test(line)) return true;
  if (OL_LINE_RE.test(line)) return true;
  if (
    idx + 1 < lines.length &&
    isTableRowCandidate(line) &&
    TABLE_SEP_RE.test(lines[idx + 1])
  ) {
    return true;
  }
  return false;
}

interface LineSourceMapEntry {
  lineIndex: number;
  colOffset: number;
}

/**
 * Parses a prose markdown slice (outside fenced code blocks) into structured blocks
 * with exact line/column source mapping for click-to-cursor editing.
 */
export function parseMarkdownBlocks(
  markdown: string,
  lineMap?: LineSourceMapEntry[]
): MarkdownBlockNode[] {
  if (!markdown.trim()) return [];
  const lines = markdown.split(/\r?\n/);
  const mapAt = (idx: number): LineSourceMapEntry =>
    lineMap?.[idx] ?? { lineIndex: idx, colOffset: 0 };

  const blocks: MarkdownBlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    const src = mapAt(i);

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block (```lang ... ```)
    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      const language = fenceMatch[1] ?? "";
      const codeLines: MarkdownCodeLine[] = [];
      i += 1;
      while (i < lines.length && !FENCE_CLOSE_RE.test(lines[i])) {
        const codeSrc = mapAt(i);
        codeLines.push({
          lineIndex: codeSrc.lineIndex,
          colStart: codeSrc.colOffset,
          text: lines[i],
        });
        i += 1;
      }
      if (i < lines.length && FENCE_CLOSE_RE.test(lines[i])) {
        i += 1;
      }
      blocks.push({
        kind: "code_block",
        language,
        code: codeLines.map((l) => l.text).join("\n"),
        lines: codeLines,
      });
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(trimmed) && !UL_LINE_RE.test(line)) {
      blocks.push({ kind: "hr", lineIndex: src.lineIndex });
      i += 1;
      continue;
    }

    // ATX Heading (# .. ######)
    const hMatch = HEADING_LINE_RE.exec(line);
    if (hMatch) {
      const hashes = hMatch[1].trim().length;
      const level = Math.min(6, Math.max(1, hashes)) as 1 | 2 | 3 | 4 | 5 | 6;
      const colStart = src.colOffset + hMatch[1].length;
      const colEnd = colStart + hMatch[2].length;
      blocks.push({
        kind: "heading",
        level,
        lineIndex: src.lineIndex,
        colStart,
        colEnd,
        children: parseInlineMarkdown(hMatch[2], 0),
      });
      i += 1;
      continue;
    }

    // Blockquote (> ...) or GitHub-style Callout (> [!NOTE] ...)
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      const quoteMap: LineSourceMapEntry[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        const qSrc = mapAt(i);
        const qMatch = QUOTE_LINE_RE.exec(lines[i]);
        const prefixLen = qMatch ? qMatch[1].length : 0;
        quoteLines.push(qMatch ? qMatch[2] : lines[i]);
        quoteMap.push({
          lineIndex: qSrc.lineIndex,
          colOffset: qSrc.colOffset + prefixLen,
        });
        i += 1;
      }
      const calloutMatch =
        quoteLines.length > 0 ? CALLOUT_TAG_RE.exec(quoteLines[0].trim()) : null;
      if (calloutMatch) {
        const variant = calloutMatch[1].toLowerCase() as MarkdownCalloutVariant;
        blocks.push({
          kind: "callout",
          variant,
          blocks: parseMarkdownBlocks(
            quoteLines.slice(1).join("\n"),
            quoteMap.slice(1)
          ),
        });
      } else {
        blocks.push({
          kind: "blockquote",
          blocks: parseMarkdownBlocks(quoteLines.join("\n"), quoteMap),
        });
      }
      continue;
    }

    // GFM Pipe Table
    if (
      i + 1 < lines.length &&
      isTableRowCandidate(line) &&
      TABLE_SEP_RE.test(lines[i + 1])
    ) {
      const headers = splitTableRowWithOffsets(
        line,
        src.lineIndex,
        src.colOffset
      );
      i += 2; // Skip header & separator
      const bodyRows: MarkdownLineSpan[][] = [];
      while (
        i < lines.length &&
        isTableRowCandidate(lines[i]) &&
        lines[i].trim() !== ""
      ) {
        const rowSrc = mapAt(i);
        const rawCells = splitTableRowWithOffsets(
          lines[i],
          rowSrc.lineIndex,
          rowSrc.colOffset
        );
        const normalized = headers.map((_, colIdx) => {
          if (rawCells[colIdx]) return rawCells[colIdx];
          const fallbackCol = rowSrc.colOffset + lines[i].trimEnd().length;
          return {
            lineIndex: rowSrc.lineIndex,
            colStart: fallbackCol,
            colEnd: fallbackCol,
            nodes: [],
          };
        });
        bodyRows.push(normalized);
        i += 1;
      }
      blocks.push({
        kind: "table",
        headers,
        rows: bodyRows,
      });
      continue;
    }

    // Task list (- [ ] / - [x])
    const taskMatch = TASK_LINE_RE.exec(line);
    if (taskMatch) {
      const items: {
        checked: boolean;
        lineIndex: number;
        colStart: number;
        colEnd: number;
        children: MarkdownInlineNode[];
      }[] = [];
      while (i < lines.length) {
        const m = TASK_LINE_RE.exec(lines[i]);
        if (!m) break;
        const itemSrc = mapAt(i);
        const colStart = itemSrc.colOffset + m[1].length;
        items.push({
          checked: m[2].toLowerCase() === "x",
          lineIndex: itemSrc.lineIndex,
          colStart,
          colEnd: colStart + m[3].length,
          children: parseInlineMarkdown(m[3], 0),
        });
        i += 1;
      }
      blocks.push({ kind: "task_list", items });
      continue;
    }

    // Unordered list
    const ulMatch = UL_LINE_RE.exec(line);
    if (ulMatch && !TASK_LINE_RE.test(line)) {
      const items: MarkdownLineSpan[] = [];
      while (i < lines.length) {
        if (TASK_LINE_RE.test(lines[i])) break;
        const m = UL_LINE_RE.exec(lines[i]);
        if (!m) break;
        const itemSrc = mapAt(i);
        const colStart = itemSrc.colOffset + m[1].length;
        items.push({
          lineIndex: itemSrc.lineIndex,
          colStart,
          colEnd: colStart + m[2].length,
          nodes: parseInlineMarkdown(m[2], 0),
        });
        i += 1;
      }
      blocks.push({ kind: "ul", items });
      continue;
    }

    // Ordered list
    const olMatch = OL_LINE_RE.exec(line);
    if (olMatch) {
      const start = Number.parseInt(olMatch[2], 10) || 1;
      const items: MarkdownLineSpan[] = [];
      while (i < lines.length) {
        const m = OL_LINE_RE.exec(lines[i]);
        if (!m) break;
        const itemSrc = mapAt(i);
        const colStart = itemSrc.colOffset + m[1].length;
        items.push({
          lineIndex: itemSrc.lineIndex,
          colStart,
          colEnd: colStart + m[3].length,
          nodes: parseInlineMarkdown(m[3], 0),
        });
        i += 1;
      }
      blocks.push({ kind: "ol", start, items });
      continue;
    }

    // Paragraph (consecutive non-blank, non-block-starter lines)
    const paraLines: MarkdownLineSpan[] = [];
    while (i < lines.length && !isBlockStarter(lines, i)) {
      const pSrc = mapAt(i);
      const pLine = lines[i];
      const leadingWs = /^\s*/.exec(pLine)?.[0].length ?? 0;
      const trimmedEnd = pLine.trimEnd();
      const content = trimmedEnd.slice(leadingWs);
      paraLines.push({
        lineIndex: pSrc.lineIndex,
        colStart: pSrc.colOffset + leadingWs,
        colEnd: pSrc.colOffset + trimmedEnd.length,
        nodes: parseInlineMarkdown(content, 0),
      });
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ kind: "paragraph", lines: paraLines });
    } else {
      i += 1;
    }
  }

  return blocks;
}
