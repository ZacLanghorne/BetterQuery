export type MarkdownInlineNode =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "strong"; children: MarkdownInlineNode[] }
  | { kind: "em"; children: MarkdownInlineNode[] }
  | { kind: "del"; children: MarkdownInlineNode[] }
  | { kind: "link"; label: string; href: string };

export type MarkdownBlockNode =
  | { kind: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; children: MarkdownInlineNode[] }
  | { kind: "paragraph"; lines: MarkdownInlineNode[][] }
  | { kind: "ul"; items: MarkdownInlineNode[][] }
  | { kind: "ol"; start: number; items: MarkdownInlineNode[][] }
  | { kind: "blockquote"; blocks: MarkdownBlockNode[] }
  | { kind: "hr" }
  | { kind: "table"; headers: MarkdownInlineNode[][]; rows: MarkdownInlineNode[][][] };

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
 * ~~strike~~, *em*, and _em_) while preserving snake_case SQL identifiers verbatim.
 */
export function parseInlineMarkdown(text: string): MarkdownInlineNode[] {
  if (!text) return [];
  const out: MarkdownInlineNode[] = [];
  let buf = "";
  let i = 0;

  const flushText = () => {
    if (buf) {
      out.push({ kind: "text", text: buf });
      buf = "";
    }
  };

  while (i < text.length) {
    const ch = text[i];

    // 1. Escaped punctuation (e.g. \* \_ \`)
    if (ch === "\\" && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!~|]/.test(text[i + 1])) {
      buf += text[i + 1];
      i += 2;
      continue;
    }

    // 2. Inline code `...`
    if (ch === "`") {
      const close = text.indexOf("`", i + 1);
      if (close > i + 1) {
        flushText();
        out.push({ kind: "code", text: text.slice(i + 1, close) });
        i = close + 1;
        continue;
      }
      buf += ch;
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
            out.push({ kind: "link", label, href });
            i = closeParen + 1;
            continue;
          }
        }
      }
      buf += ch;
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
          children: [
            {
              kind: "em",
              children: parseInlineMarkdown(text.slice(i + 3, close)),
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
          children: parseInlineMarkdown(text.slice(i + 2, close)),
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
          children: parseInlineMarkdown(text.slice(i + 2, close)),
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
          children: parseInlineMarkdown(text.slice(i + 2, close)),
        });
        i = close + 2;
        continue;
      }
    }

    // 7. Italic *...* (no whitespace right inside markers)
    if (ch === "*" && i + 1 < text.length && !/\s/.test(text[i + 1]) && text[i + 1] !== "*") {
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
          children: parseInlineMarkdown(text.slice(i + 1, close)),
        });
        i = close + 1;
        continue;
      }
    }

    // 8. Italic _..._ ONLY when standalone (never inside SQL identifiers like row_label)
    // and never pairing across a closer that belongs to an inner _..._ span (e.g. `_PARTITIONDATE ... _note_`).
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
          children: parseInlineMarkdown(text.slice(i + 1, close)),
        });
        i = close + 1;
        continue;
      }
    }

    buf += ch;
    i += 1;
  }

  flushText();
  return out;
}

const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const HR_RE = /^(?:\s*[-*_]\s*){3,}$/;
const UL_RE = /^\s*[-*+]\s+(.+)$/;
const OL_RE = /^\s*(\d+)\.\s+(.+)$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;

function splitTableRow(line: string): string[] {
  const trimmed = line.trim();
  const stripped = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  return stripped.split("|").map((c) => c.trim());
}

function isTableRowCandidate(line: string): boolean {
  return line.includes("|") && splitTableRow(line).length >= 2;
}

function isBlockStarter(lines: string[], idx: number): boolean {
  const line = lines[idx];
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (HEADING_RE.test(trimmed)) return true;
  if (HR_RE.test(trimmed)) return true;
  if (trimmed.startsWith(">")) return true;
  if (UL_RE.test(line)) return true;
  if (OL_RE.test(line)) return true;
  if (
    idx + 1 < lines.length &&
    isTableRowCandidate(line) &&
    TABLE_SEP_RE.test(lines[idx + 1])
  ) {
    return true;
  }
  return false;
}

/**
 * Parses a prose markdown slice (outside fenced code blocks) into structured blocks.
 */
export function parseMarkdownBlocks(markdown: string): MarkdownBlockNode[] {
  if (!markdown.trim()) return [];
  const lines = markdown.split(/\r?\n/);
  const blocks: MarkdownBlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(trimmed) && !UL_RE.test(line)) {
      blocks.push({ kind: "hr" });
      i += 1;
      continue;
    }

    // ATX Heading (# .. ######)
    const hMatch = HEADING_RE.exec(trimmed);
    if (hMatch) {
      const level = hMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({
        kind: "heading",
        level,
        children: parseInlineMarkdown(hMatch[2].trim()),
      });
      i += 1;
      continue;
    }

    // Blockquote (> ...)
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      blocks.push({
        kind: "blockquote",
        blocks: parseMarkdownBlocks(quoteLines.join("\n")),
      });
      continue;
    }

    // GFM Pipe Table
    if (
      i + 1 < lines.length &&
      isTableRowCandidate(line) &&
      TABLE_SEP_RE.test(lines[i + 1])
    ) {
      const headerCells = splitTableRow(line);
      i += 2; // Skip header & separator
      const bodyRows: MarkdownInlineNode[][][] = [];
      while (i < lines.length && isTableRowCandidate(lines[i]) && lines[i].trim() !== "") {
        const rawCells = splitTableRow(lines[i]);
        const normalized = headerCells.map((_, colIdx) =>
          parseInlineMarkdown(rawCells[colIdx] ?? "")
        );
        bodyRows.push(normalized);
        i += 1;
      }
      blocks.push({
        kind: "table",
        headers: headerCells.map((h) => parseInlineMarkdown(h)),
        rows: bodyRows,
      });
      continue;
    }

    // Unordered list
    const ulMatch = UL_RE.exec(line);
    if (ulMatch) {
      const items: MarkdownInlineNode[][] = [];
      while (i < lines.length) {
        const m = UL_RE.exec(lines[i]);
        if (!m) break;
        items.push(parseInlineMarkdown(m[1].trim()));
        i += 1;
      }
      blocks.push({ kind: "ul", items });
      continue;
    }

    // Ordered list
    const olMatch = OL_RE.exec(line);
    if (olMatch) {
      const start = Number.parseInt(olMatch[1], 10) || 1;
      const items: MarkdownInlineNode[][] = [];
      while (i < lines.length) {
        const m = OL_RE.exec(lines[i]);
        if (!m) break;
        items.push(parseInlineMarkdown(m[2].trim()));
        i += 1;
      }
      blocks.push({ kind: "ol", start, items });
      continue;
    }

    // Paragraph (consecutive non-blank, non-block-starter lines)
    const paraLines: MarkdownInlineNode[][] = [];
    while (i < lines.length && !isBlockStarter(lines, i)) {
      paraLines.push(parseInlineMarkdown(lines[i]));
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
