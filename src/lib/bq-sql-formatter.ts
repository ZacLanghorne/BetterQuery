import type { FormatterCommaStyle, SqlCaseStyle } from "../types/ipc";

export const UPPERCASE_KEYWORDS = new Set([
  "SELECT", "FROM", "WHERE", "GROUP", "BY", "HAVING", "ORDER", "ASC", "DESC",
  "LIMIT", "OFFSET", "QUALIFY", "WINDOW", "OVER", "PARTITION", "ROWS", "RANGE",
  "UNBOUNDED", "PRECEDING", "FOLLOWING", "CURRENT", "ROW", "AS", "WITH",
  "RECURSIVE", "UNION", "ALL", "INTERSECT", "EXCEPT", "DISTINCT", "JOIN",
  "INNER", "LEFT", "RIGHT", "FULL", "CROSS", "OUTER", "ON", "USING", "UNNEST",
  "CASE", "WHEN", "THEN", "ELSE", "END", "AND", "OR", "NOT", "IN", "EXISTS",
  "BETWEEN", "LIKE", "IS", "NULL", "TRUE", "FALSE", "CAST", "SAFE_CAST",
  "CREATE", "REPLACE", "TEMP", "TEMPORARY", "TABLE", "VIEW", "MATERIALIZED",
  "IF", "DROP", "ALTER", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE",
  "MERGE", "MATCHED", "DECLARE", "DEFAULT", "BEGIN", "CALL", "STRUCT", "ARRAY",
]);

const UPPERCASE_FUNCTIONS = new Set([
  "COUNT", "SUM", "AVG", "MIN", "MAX", "ANY_VALUE", "ARRAY_AGG", "STRING_AGG",
  "COUNTIF", "COALESCE", "IFNULL", "NULLIF", "SAFE_DIVIDE", "CONCAT", "FORMAT",
  "SUBSTR", "SPLIT", "TRIM", "LOWER", "UPPER", "LENGTH", "PARSE_JSON",
  "JSON_VALUE", "JSON_QUERY", "TO_JSON_STRING", "DATE_TRUNC", "TIMESTAMP_TRUNC",
  "GENERATE_ARRAY", "ARRAY_LENGTH", "ROW_NUMBER", "RANK", "DENSE_RANK", "LAG", "LEAD",
]);

const CLAUSE_BREAK_TRIGGERS = new Set([
  "SELECT", "FROM", "WHERE", "HAVING", "QUALIFY", "LIMIT", "OFFSET", "VALUES",
]);

const MULTI_WORD_CLAUSES = new Set([
  "GROUP BY",
  "ORDER BY",
  "UNION ALL",
  "UNION DISTINCT",
  "LEFT JOIN",
  "LEFT OUTER JOIN",
  "RIGHT JOIN",
  "RIGHT OUTER JOIN",
  "INNER JOIN",
  "FULL JOIN",
  "FULL OUTER JOIN",
  "CROSS JOIN",
]);

export interface SqlFormatterOptions {
  keywordCase?: SqlCaseStyle;
  functionCase?: SqlCaseStyle;
  indentSize?: number;
  commaStyle?: FormatterCommaStyle;
  breakLogicalOperators?: boolean;
}

interface Token {
  kind: "word" | "symbol" | "whitespace" | "literal_or_comment";
  text: string;
}

function applyCase(raw: string, style: SqlCaseStyle): string {
  if (style === "lower") return raw.toLowerCase();
  if (style === "preserve") return raw;
  return raw.toUpperCase();
}

function tokenizeSql(sql: string): Token[] {
  const tokens: Token[] = [];
  const len = sql.length;
  let i = 0;

  while (i < len) {
    const ch = sql[i];
    const next = i + 1 < len ? sql[i + 1] : "";

    if (/\s/.test(ch)) {
      const start = i;
      while (i < len && /\s/.test(sql[i])) i += 1;
      tokens.push({ kind: "whitespace", text: sql.slice(start, i) });
      continue;
    }

    if ((ch === "-" && next === "-") || ch === "#") {
      const start = i;
      while (i < len && sql[i] !== "\n") i += 1;
      tokens.push({ kind: "literal_or_comment", text: sql.slice(start, i) });
      continue;
    }

    if (ch === "/" && next === "*") {
      const start = i;
      i += 2;
      while (i < len && !(sql[i] === "*" && sql[i + 1] === "/")) i += 1;
      i = Math.min(len, i + 2);
      tokens.push({ kind: "literal_or_comment", text: sql.slice(start, i) });
      continue;
    }

    if (ch === "`") {
      const start = i;
      i += 1;
      while (i < len) {
        if (sql[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (sql[i] === "`") {
          i += 1;
          break;
        }
        i += 1;
      }
      tokens.push({ kind: "literal_or_comment", text: sql.slice(start, i) });
      continue;
    }

    if (
      (ch === "'" || ch === '"') &&
      sql[i + 1] === ch &&
      sql[i + 2] === ch
    ) {
      const start = i;
      const q = ch;
      i += 3;
      while (i < len) {
        if (sql[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (sql[i] === q && sql[i + 1] === q && sql[i + 2] === q) {
          i += 3;
          break;
        }
        i += 1;
      }
      tokens.push({ kind: "literal_or_comment", text: sql.slice(start, i) });
      continue;
    }

    if (ch === "'" || ch === '"') {
      const start = i;
      const q = ch;
      i += 1;
      while (i < len) {
        if (sql[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (sql[i] === q) {
          i += 1;
          break;
        }
        i += 1;
      }
      tokens.push({ kind: "literal_or_comment", text: sql.slice(start, i) });
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < len && /[A-Za-z0-9_]/.test(sql[i])) i += 1;
      tokens.push({ kind: "word", text: sql.slice(start, i) });
      continue;
    }

    if (/[0-9]/.test(ch)) {
      const start = i;
      while (i < len && /[0-9.]/.test(sql[i])) i += 1;
      tokens.push({ kind: "literal_or_comment", text: sql.slice(start, i) });
      continue;
    }

    tokens.push({ kind: "symbol", text: ch });
    i += 1;
  }

  return tokens;
}

/**
 * Formats BigQuery Standard SQL according to configurable case, indentation,
 * comma placement, and logical-operator line breaks while preserving literals,
 * backticks, and comments.
 */
export function formatBigQuerySql(
  sql: string,
  options?: SqlFormatterOptions
): string {
  const keywordCase = options?.keywordCase ?? "upper";
  const functionCase = options?.functionCase ?? "upper";
  const indentUnit = " ".repeat(Math.max(1, Math.min(8, options?.indentSize ?? 2)));
  const commaStyle = options?.commaStyle ?? "trailing";
  const breakLogicalOperators = options?.breakLogicalOperators ?? false;

  const rawTokens = tokenizeSql(sql.trim()).filter(
    (t) => t.kind !== "whitespace"
  );
  if (rawTokens.length === 0) return "";

  const out: string[] = [];
  let parenDepth = 0;
  let pendingBetweenAnd = false;

  const pushSpaceIfNeeded = () => {
    const last = out[out.length - 1];
    if (
      !last ||
      last.endsWith("\n") ||
      last.endsWith(" ") ||
      last.endsWith("(") ||
      last.endsWith(".")
    ) {
      return;
    }
    out.push(" ");
  };

  const pushNewline = (indent = 0) => {
    while (out.length > 0 && out[out.length - 1] === " ") out.pop();
    if (out.length > 0 && !out[out.length - 1].endsWith("\n")) {
      out.push("\n");
    }
    if (indent > 0) {
      out.push(indentUnit.repeat(indent));
    }
  };

  for (let i = 0; i < rawTokens.length; i++) {
    const tok = rawTokens[i];
    const prev = i > 0 ? rawTokens[i - 1] : null;
    const next = i + 1 < rawTokens.length ? rawTokens[i + 1] : null;

    if (tok.kind === "literal_or_comment") {
      const isLineComment =
        tok.text.startsWith("--") || tok.text.startsWith("#");
      if (isLineComment && prev && prev.text !== ";") {
        pushSpaceIfNeeded();
      } else if (isLineComment && out.length > 0) {
        pushNewline(parenDepth);
      } else {
        pushSpaceIfNeeded();
      }
      out.push(tok.text);
      if (isLineComment) {
        pushNewline(parenDepth);
      }
      continue;
    }

    if (tok.kind === "word") {
      const prevIsDot = prev?.text === ".";
      const upper = tok.text.toUpperCase();
      const isFuncCall = next?.text === "(" && UPPERCASE_FUNCTIONS.has(upper);

      let wordText = tok.text;
      if (!prevIsDot) {
        if (isFuncCall) {
          wordText = applyCase(tok.text, functionCase);
        } else if (UPPERCASE_KEYWORDS.has(upper)) {
          wordText = applyCase(tok.text, keywordCase);
        }
      }

      if (parenDepth === 0 && !prevIsDot) {
        const nextTok = i + 1 < rawTokens.length ? rawTokens[i + 1] : null;
        const next2Tok = i + 2 < rawTokens.length ? rawTokens[i + 2] : null;
        const nextUpper =
          nextTok?.kind === "word" ? nextTok.text.toUpperCase() : "";
        const next2Upper =
          next2Tok?.kind === "word" ? next2Tok.text.toUpperCase() : "";
        const twoWord = `${upper} ${nextUpper}`;
        const threeWord = `${upper} ${nextUpper} ${next2Upper}`;

        if (MULTI_WORD_CLAUSES.has(threeWord) && nextTok && next2Tok) {
          pendingBetweenAnd = false;
          if (out.length > 0) pushNewline(0);
          out.push(
            [tok.text, nextTok.text, next2Tok.text]
              .map((part) => applyCase(part, keywordCase))
              .join(" ")
          );
          i += 2;
          continue;
        }
        if (MULTI_WORD_CLAUSES.has(twoWord) && nextTok) {
          pendingBetweenAnd = false;
          if (out.length > 0) pushNewline(0);
          out.push(
            [tok.text, nextTok.text]
              .map((part) => applyCase(part, keywordCase))
              .join(" ")
          );
          i += 1;
          continue;
        }
        if (CLAUSE_BREAK_TRIGGERS.has(upper)) {
          pendingBetweenAnd = false;
          if (out.length > 0) {
            pushNewline(0);
            out.push(wordText);
            continue;
          }
        }
        if (upper === "JOIN") {
          pendingBetweenAnd = false;
          pushNewline(0);
          out.push(wordText);
          continue;
        }
        if (upper === "BETWEEN") {
          pendingBetweenAnd = true;
        } else if (upper === "AND" && pendingBetweenAnd) {
          pendingBetweenAnd = false;
        } else if (
          breakLogicalOperators &&
          (upper === "AND" || upper === "OR") &&
          out.length > 0
        ) {
          pushNewline(1);
          out.push(wordText);
          continue;
        }
      }

      pushSpaceIfNeeded();
      out.push(wordText);
      continue;
    }

    // Symbol handling
    if (tok.text === "(") {
      if (prev?.kind === "word" && UPPERCASE_KEYWORDS.has(prev.text.toUpperCase())) {
        pushSpaceIfNeeded();
      }
      parenDepth += 1;
      out.push("(");
      continue;
    }
    if (tok.text === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      while (out.length > 0 && out[out.length - 1] === " ") out.pop();
      out.push(")");
      continue;
    }
    if (tok.text === ",") {
      while (out.length > 0 && out[out.length - 1] === " ") out.pop();
      if (parenDepth === 0) {
        if (commaStyle === "leading") {
          pushNewline(1);
          out.push(", ");
        } else {
          out.push(",");
          pushNewline(1);
        }
      } else {
        out.push(",");
        out.push(" ");
      }
      continue;
    }
    if (tok.text === ".") {
      while (out.length > 0 && out[out.length - 1] === " ") out.pop();
      out.push(".");
      continue;
    }
    if (tok.text === ";") {
      pendingBetweenAnd = false;
      while (out.length > 0 && out[out.length - 1] === " ") out.pop();
      out.push(";");
      if (i + 1 < rawTokens.length) {
        pushNewline(0);
        out.push("\n");
      }
      continue;
    }

    pushSpaceIfNeeded();
    out.push(tok.text);
  }

  return out
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}
