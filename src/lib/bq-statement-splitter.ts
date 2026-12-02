export interface SqlStatement {
  sql: string;
  startOffset: number;
  endOffset: number;
  startLine: number;
  endLine: number;
}

function lineNumberAt(text: string, offset: number): number {
  let line = 1;
  const limit = Math.min(offset, text.length);
  for (let i = 0; i < limit; i++) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function isIdentChar(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch);
}

/**
 * Splits a BigQuery script into top-level executable statements, respecting
 * strings ('...', "...", '''...''', """..."""), backticks (`...`), comments
 * (--, #, /* ... * /), CASE...END expressions, and BEGIN...END scripting blocks.
 */
export function splitBigQueryStatements(fullSql: string): SqlStatement[] {
  const statements: SqlStatement[] = [];
  const len = fullSql.length;

  let segStart = 0;
  let caseDepth = 0;
  let beginDepth = 0;
  let i = 0;

  const pushSegment = (rawStart: number, rawEnd: number) => {
    let start = rawStart;
    let end = rawEnd;
    while (start < end && /\s/.test(fullSql[start])) start += 1;
    while (end > start && /\s/.test(fullSql[end - 1])) end -= 1;
    if (start >= end) return;

    const slice = fullSql.slice(start, end);
    // Ignore segments that contain only comments/semicolons
    const stripped = slice
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/--.*$/gm, "")
      .replace(/#.*$/gm, "")
      .replace(/;/g, "")
      .trim();
    if (!stripped) return;

    statements.push({
      sql: slice,
      startOffset: start,
      endOffset: end,
      startLine: lineNumberAt(fullSql, start),
      endLine: lineNumberAt(fullSql, Math.max(start, end - 1)),
    });
  };

  while (i < len) {
    const ch = fullSql[i];
    const next = i + 1 < len ? fullSql[i + 1] : "";

    // Line comment -- or #
    if ((ch === "-" && next === "-") || ch === "#") {
      i += ch === "#" ? 1 : 2;
      while (i < len && fullSql[i] !== "\n") i += 1;
      continue;
    }

    // Block comment /* ... */
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < len && !(fullSql[i] === "*" && fullSql[i + 1] === "/")) i += 1;
      i = Math.min(len, i + 2);
      continue;
    }

    // Backticked identifier `...`
    if (ch === "`") {
      i += 1;
      while (i < len) {
        if (fullSql[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (fullSql[i] === "`") {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Triple-quoted strings '''...''' or """..."""
    if (
      (ch === "'" || ch === '"') &&
      fullSql[i + 1] === ch &&
      fullSql[i + 2] === ch
    ) {
      const quote = ch;
      i += 3;
      while (i < len) {
        if (fullSql[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (
          fullSql[i] === quote &&
          fullSql[i + 1] === quote &&
          fullSql[i + 2] === quote
        ) {
          i += 3;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Single or double-quoted string
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < len) {
        if (fullSql[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (fullSql[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Keywords CASE / BEGIN / END
    if (/[A-Za-z_]/.test(ch)) {
      const prevChar = i > 0 ? fullSql[i - 1] : "";
      const wordStart = i;
      while (i < len && isIdentChar(fullSql[i])) i += 1;
      if (prevChar !== ".") {
        const word = fullSql.slice(wordStart, i).toUpperCase();
        if (word === "CASE") {
          caseDepth += 1;
        } else if (word === "BEGIN") {
          beginDepth += 1;
        } else if (word === "END") {
          if (caseDepth > 0) {
            caseDepth -= 1;
          } else if (beginDepth > 0) {
            beginDepth -= 1;
          }
        }
      }
      continue;
    }

    // Statement terminator
    if (ch === ";" && beginDepth === 0) {
      pushSegment(segStart, i + 1);
      segStart = i + 1;
    }

    i += 1;
  }

  if (segStart < len) {
    pushSegment(segStart, len);
  }

  return statements;
}

export function getStatementAtOffset(
  fullSql: string,
  cursorOffset: number
): SqlStatement | null {
  const statements = splitBigQueryStatements(fullSql);
  if (statements.length === 0) return null;

  const clamped = Math.max(0, Math.min(cursorOffset, fullSql.length));

  for (const stmt of statements) {
    if (clamped >= stmt.startOffset && clamped <= stmt.endOffset) {
      return stmt;
    }
    // Cursor on the same line right after trailing semicolon / spaces
    if (clamped > stmt.endOffset) {
      const between = fullSql.slice(stmt.endOffset, clamped);
      if (!between.includes("\n") && between.trim() === "") {
        return stmt;
      }
    }
  }

  for (const stmt of statements) {
    if (stmt.startOffset > clamped) {
      return stmt;
    }
  }

  return statements[statements.length - 1];
}
