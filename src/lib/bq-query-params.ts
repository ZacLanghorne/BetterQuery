import type { QueryParameterInput } from "../types/ipc";

export const BQ_QUERY_PARAM_TYPES = [
  "STRING",
  "INT64",
  "FLOAT64",
  "BOOL",
  "DATE",
  "DATETIME",
  "TIMESTAMP",
  "NUMERIC",
  "JSON",
  "ARRAY<STRING>",
  "ARRAY<INT64>",
  "ARRAY<FLOAT64>",
  "ARRAY<DATE>",
] as const;

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch);
}

/**
 * Extracts unique BigQuery named query parameter names (`@param_name`) in order of
 * first appearance, skipping SQL comments, quoted string literals, backtick
 * identifiers, and `@@system_variables`.
 */
export function extractNamedQueryParameters(sql: string): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const len = sql.length;
  let i = 0;

  while (i < len) {
    const ch = sql[i];
    const next = i + 1 < len ? sql[i + 1] : "";

    // Line comments: -- or #
    if ((ch === "-" && next === "-") || ch === "#") {
      i += ch === "#" ? 1 : 2;
      while (i < len && sql[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    // Block comments: /* ... */
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < len && !(sql[i] === "*" && sql[i + 1] === "/")) {
        i += 1;
      }
      i += 2;
      continue;
    }

    // Triple-quoted strings: '''...''' or """..."""
    if (
      (ch === "'" || ch === '"') &&
      sql[i + 1] === ch &&
      sql[i + 2] === ch
    ) {
      const quote = ch.repeat(3);
      i += 3;
      while (i < len) {
        if (sql[i] === "\\") {
          i += 2;
          continue;
        }
        if (sql.startsWith(quote, i)) {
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
        if (sql[i] === "\\") {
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

    // Named query parameter: @identifier (but not @@system_var or word@domain)
    if (ch === "@") {
      if (next === "@") {
        i += 2;
        while (i < len && isIdentPart(sql[i])) {
          i += 1;
        }
        continue;
      }
      const prev = i > 0 ? sql[i - 1] : "";
      if (prev && isIdentPart(prev)) {
        i += 1;
        continue;
      }
      if (next && isIdentStart(next)) {
        let end = i + 2;
        while (end < len && isIdentPart(sql[end])) {
          end += 1;
        }
        const name = sql.slice(i + 1, end);
        if (!seen.has(name)) {
          seen.add(name);
          ordered.push(name);
        }
        i = end;
        continue;
      }
    }

    i += 1;
  }

  return ordered;
}

export function normalizeParamName(name: string): string {
  return name.trim().replace(/^@+/, "").trim();
}

export function findUnconfiguredQueryParams(
  sql: string,
  configured: QueryParameterInput[]
): string[] {
  const configuredSet = new Set(
    configured
      .map((p) => normalizeParamName(p.name))
      .filter(Boolean)
  );
  return extractNamedQueryParameters(sql).filter(
    (name) => !configuredSet.has(name)
  );
}

export function defaultValueForParamType(paramType: string): string {
  const upper = paramType.trim().toUpperCase();
  if (upper === "BOOL") return "true";
  if (upper === "INT64" || upper === "FLOAT64" || upper === "NUMERIC") return "0";
  if (upper === "DATE") return new Date().toISOString().slice(0, 10);
  return "";
}
