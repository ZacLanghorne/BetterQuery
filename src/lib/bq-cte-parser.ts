import { extractReferencedTables, type TableTuple } from "./bq-sql-context";
import { getStatementAtOffset } from "./bq-statement-splitter";
import type { CachedColumnInfo } from "../types/ipc";

export type SqlTokenKind =
  | "word"
  | "ident"
  | "number"
  | "string"
  | "punct"
  | "op";

export interface SqlToken {
  kind: SqlTokenKind;
  value: string;
  upper: string;
  quoted: boolean;
  start: number;
  end: number;
}

export interface CteDefinition {
  name: string;
  nameStart: number;
  nameEnd: number;
  bodyStart: number;
  bodyEnd: number;
  bodySql: string;
  defEnd: number;
  isRecursive: boolean;
  visiblePriorCteNames: string[];
  /** Internal token slice for this CTE body, relative to statementSql. */
  bodyTokens: SqlToken[];
  /** Offset of statementSql within fullSql. */
  stmtOffset: number;
  statementSql: string;
}

export interface QuerySourceSubquery {
  kind: "subquery";
  alias: string | null;
  bodySql: string;
  visibleCteNames: string[];
  bodyTokens: SqlToken[];
  stmtOffset: number;
  statementSql: string;
}

export type QuerySourceRef =
  | {
      kind: "table";
      projectId: string;
      datasetId: string;
      tableName: string;
      alias: string | null;
    }
  | {
      kind: "cte";
      cteName: string;
      alias: string | null;
    }
  | QuerySourceSubquery;

export interface WildcardReplaceItem {
  columnName: string;
  exprSql: string;
}

export interface WildcardProjection {
  startOffset: number;
  endOffset: number;
  qualifier: string | null;
  exceptColumns: string[];
  replaceItems: WildcardReplaceItem[];
}

export interface ResolvedColumn {
  name: string;
  isNested: boolean;
  dataType: string | null;
  mode: string | null;
  description: string | null;
  sourceName: string;
  sourceKind: "table" | "cte" | "subquery";
  ordinalPos: number;
}

export interface SqlScopeAnalysis {
  statementSql: string;
  statementStartOffset: number;
  visibleCtes: CteDefinition[];
  allCtes: CteDefinition[];
  activeSources: QuerySourceRef[];
  activeSelectRange: { startOffset: number; endOffset: number } | null;
  activeWildcards: WildcardProjection[];
}

const RESERVED_POST_TABLE = new Set([
  "WHERE",
  "ON",
  "USING",
  "GROUP",
  "ORDER",
  "HAVING",
  "LIMIT",
  "OFFSET",
  "QUALIFY",
  "UNION",
  "INTERSECT",
  "EXCEPT",
  "INNER",
  "LEFT",
  "RIGHT",
  "FULL",
  "CROSS",
  "NATURAL",
  "OUTER",
  "JOIN",
  "SET",
  "VALUES",
  "WINDOW",
  "AS",
  "FOR",
  "TABLESAMPLE",
  "PIVOT",
  "UNPIVOT",
  "WITH",
  "SELECT",
  "FROM",
  "INTO",
]);

const CLAUSE_END_KEYWORDS = new Set([
  "FROM",
  "WHERE",
  "GROUP",
  "HAVING",
  "QUALIFY",
  "WINDOW",
  "ORDER",
  "LIMIT",
  "OFFSET",
  "UNION",
  "INTERSECT",
  "EXCEPT",
  "INTO",
  "SET",
  "VALUES",
]);

const FROM_CLAUSE_END_KEYWORDS = new Set([
  "WHERE",
  "GROUP",
  "HAVING",
  "QUALIFY",
  "WINDOW",
  "ORDER",
  "LIMIT",
  "OFFSET",
  "UNION",
  "INTERSECT",
  "EXCEPT",
  "SET",
  "VALUES",
  "FOR",
]);

const JOIN_MODIFIER_KEYWORDS = new Set([
  "INNER",
  "LEFT",
  "RIGHT",
  "FULL",
  "CROSS",
  "OUTER",
  "NATURAL",
]);

const NON_ALIAS_KEYWORDS = new Set([
  "SELECT",
  "ALL",
  "DISTINCT",
  "AS",
  "FROM",
  "WHERE",
  "GROUP",
  "BY",
  "HAVING",
  "ORDER",
  "ASC",
  "DESC",
  "NULLS",
  "FIRST",
  "LAST",
  "LIMIT",
  "OFFSET",
  "QUALIFY",
  "WINDOW",
  "OVER",
  "PARTITION",
  "ROWS",
  "RANGE",
  "GROUPS",
  "BETWEEN",
  "AND",
  "OR",
  "NOT",
  "IN",
  "IS",
  "LIKE",
  "ILIKE",
  "EXISTS",
  "CASE",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
  "CAST",
  "SAFE_CAST",
  "NULL",
  "TRUE",
  "FALSE",
  "UNION",
  "INTERSECT",
  "EXCEPT",
  "JOIN",
  "ON",
  "USING",
  "WITH",
  "RECURSIVE",
  "STRUCT",
  "ARRAY",
  "IGNORE",
  "RESPECT",
]);

export function tokenizeBigQuerySql(sql: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  const len = sql.length;
  let i = 0;

  while (i < len) {
    const ch = sql[i];

    // Whitespace
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Line comments -- or #
    if ((ch === "-" && sql[i + 1] === "-") || ch === "#") {
      i += ch === "#" ? 1 : 2;
      while (i < len && sql[i] !== "\n") i += 1;
      continue;
    }

    // Block comment /* ... */
    if (ch === "/" && sql[i + 1] === "*") {
      i += 2;
      while (i < len && !(sql[i] === "*" && sql[i + 1] === "/")) i += 1;
      i = Math.min(len, i + 2);
      continue;
    }

    // Backticked identifier `...`
    if (ch === "`") {
      const start = i;
      i += 1;
      let val = "";
      while (i < len) {
        if (sql[i] === "\\" && i + 1 < len) {
          val += sql[i + 1];
          i += 2;
          continue;
        }
        if (sql[i] === "`") {
          i += 1;
          break;
        }
        val += sql[i];
        i += 1;
      }
      tokens.push({
        kind: "ident",
        value: val,
        upper: val.toUpperCase(),
        quoted: true,
        start,
        end: i,
      });
      continue;
    }

    // Prefixed raw/bytes string literals: r'...', b'...', rb'...', br'...'
    if (/[rRbB]/.test(ch)) {
      let prefixLen = 0;
      let isRaw = false;
      const lower1 = ch.toLowerCase();
      const next1 = sql[i + 1];
      const next2 = sql[i + 2];
      if (next1 === "'" || next1 === '"') {
        prefixLen = 1;
        isRaw = lower1 === "r";
      } else if (
        next1 &&
        ((lower1 === "r" && next1.toLowerCase() === "b") ||
          (lower1 === "b" && next1.toLowerCase() === "r")) &&
        (next2 === "'" || next2 === '"')
      ) {
        prefixLen = 2;
        isRaw = true;
      }

      if (prefixLen > 0) {
        const start = i;
        i += prefixLen;
        const quote = sql[i];
        const isTriple = sql[i + 1] === quote && sql[i + 2] === quote;
        i += isTriple ? 3 : 1;
        while (i < len) {
          if (!isRaw && sql[i] === "\\" && i + 1 < len) {
            i += 2;
            continue;
          }
          if (isTriple) {
            if (
              sql[i] === quote &&
              sql[i + 1] === quote &&
              sql[i + 2] === quote
            ) {
              i += 3;
              break;
            }
          } else if (sql[i] === quote) {
            i += 1;
            break;
          }
          i += 1;
        }
        tokens.push({
          kind: "string",
          value: sql.slice(start, i),
          upper: "",
          quoted: false,
          start,
          end: i,
        });
        continue;
      }
    }

    // Standard single/double/triple-quoted string
    if (ch === "'" || ch === '"') {
      const start = i;
      const quote = ch;
      const isTriple = sql[i + 1] === quote && sql[i + 2] === quote;
      i += isTriple ? 3 : 1;
      while (i < len) {
        if (sql[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (isTriple) {
          if (
            sql[i] === quote &&
            sql[i + 1] === quote &&
            sql[i + 2] === quote
          ) {
            i += 3;
            break;
          }
        } else if (sql[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      tokens.push({
        kind: "string",
        value: sql.slice(start, i),
        upper: "",
        quoted: false,
        start,
        end: i,
      });
      continue;
    }

    // Number literal
    if (
      /[0-9]/.test(ch) ||
      (ch === "." && i + 1 < len && /[0-9]/.test(sql[i + 1]))
    ) {
      const start = i;
      while (i < len && /[0-9_]/.test(sql[i])) i += 1;
      if (i < len && sql[i] === ".") {
        i += 1;
        while (i < len && /[0-9_]/.test(sql[i])) i += 1;
      }
      if (i < len && (sql[i] === "e" || sql[i] === "E")) {
        i += 1;
        if (i < len && (sql[i] === "+" || sql[i] === "-")) i += 1;
        while (i < len && /[0-9_]/.test(sql[i])) i += 1;
      }
      const raw = sql.slice(start, i);
      tokens.push({
        kind: "number",
        value: raw,
        upper: raw.toUpperCase(),
        quoted: false,
        start,
        end: i,
      });
      continue;
    }

    // Word / identifier
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < len && /[A-Za-z0-9_]/.test(sql[i])) i += 1;
      const raw = sql.slice(start, i);
      tokens.push({
        kind: "word",
        value: raw,
        upper: raw.toUpperCase(),
        quoted: false,
        start,
        end: i,
      });
      continue;
    }

    // Punctuation
    if (ch === "(" || ch === ")" || ch === "," || ch === "." || ch === ";") {
      tokens.push({
        kind: "punct",
        value: ch,
        upper: ch,
        quoted: false,
        start: i,
        end: i + 1,
      });
      i += 1;
      continue;
    }

    // Operators & symbols (keep single-char for *, +, -, /, etc., or multi-char comparison)
    const two = sql.slice(i, i + 2);
    if (two === "!=" || two === "<>" || two === "<=" || two === ">=" || two === "||" || two === "=>") {
      tokens.push({
        kind: "op",
        value: two,
        upper: two,
        quoted: false,
        start: i,
        end: i + 2,
      });
      i += 2;
      continue;
    }

    tokens.push({
      kind: "op",
      value: ch,
      upper: ch,
      quoted: false,
      start: i,
      end: i + 1,
    });
    i += 1;
  }

  return tokens;
}

function isKeyword(tok: SqlToken | undefined, kw: string): boolean {
  return Boolean(tok && !tok.quoted && tok.kind === "word" && tok.upper === kw);
}

function isIdentToken(tok: SqlToken | undefined): tok is SqlToken {
  return Boolean(tok && (tok.kind === "word" || tok.kind === "ident"));
}

function findMatchingParen(tokens: SqlToken[], openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < tokens.length; i++) {
    const val = tokens[i].value;
    if (val === "(" && !tokens[i].quoted) {
      depth += 1;
    } else if (val === ")" && !tokens[i].quoted) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findQueryStartIndex(tokens: SqlToken[]): number {
  if (tokens.length === 0) return 0;
  const first = tokens[0];
  if (isKeyword(first, "WITH") || isKeyword(first, "SELECT") || first.value === "(") {
    return 0;
  }

  if (isKeyword(first, "CREATE") || isKeyword(first, "EXPORT")) {
    let depth = 0;
    for (let i = 1; i < tokens.length; i++) {
      const t = tokens[i];
      if (!t.quoted && t.value === "(") depth += 1;
      else if (!t.quoted && t.value === ")") depth = Math.max(0, depth - 1);
      else if (depth === 0 && isKeyword(t, "AS")) {
        const next = tokens[i + 1];
        if (
          isKeyword(next, "WITH") ||
          isKeyword(next, "SELECT") ||
          next?.value === "("
        ) {
          return i + 1;
        }
      }
    }
  }

  if (isKeyword(first, "INSERT")) {
    let i = 1;
    if (isKeyword(tokens[i], "INTO")) i += 1;
    // Skip target table identifier(s)
    while (i < tokens.length) {
      if (isIdentToken(tokens[i]) || tokens[i].value === "." || tokens[i].value === "-") {
        i += 1;
      } else {
        break;
      }
    }
    if (tokens[i]?.value === "(") {
      const close = findMatchingParen(tokens, i);
      // Could be column list `(col1, col2)` before `WITH`/`SELECT`, or `(SELECT ...)`
      const inside = tokens[i + 1];
      if (isKeyword(inside, "WITH") || isKeyword(inside, "SELECT")) {
        return i;
      }
      if (close !== -1) {
        i = close + 1;
      }
    }
    if (
      isKeyword(tokens[i], "WITH") ||
      isKeyword(tokens[i], "SELECT") ||
      tokens[i]?.value === "("
    ) {
      return i;
    }
  }

  return 0;
}

interface ParsedWithClause {
  ctes: CteDefinition[];
  afterIndex: number;
}

function parseWithClause(
  tokens: SqlToken[],
  startIdx: number,
  fullSql: string,
  statementSql: string,
  stmtOffset: number,
  outerVisibleNames: string[]
): ParsedWithClause {
  if (!isKeyword(tokens[startIdx], "WITH")) {
    return { ctes: [], afterIndex: startIdx };
  }

  let i = startIdx + 1;
  let isRecursive = false;
  if (isKeyword(tokens[i], "RECURSIVE")) {
    isRecursive = true;
    i += 1;
  }

  const ctes: CteDefinition[] = [];
  const priorNames = [...outerVisibleNames];

  while (i < tokens.length) {
    const nameTok = tokens[i];
    if (!isIdentToken(nameTok)) break;
    // Guard against accidentally consuming SQL keywords if query is incomplete
    if (!nameTok.quoted && (nameTok.upper === "SELECT" || nameTok.upper === "FROM")) {
      break;
    }
    i += 1;

    // Optional explicit column list `cte_name(col1, col2) AS (...)`
    if (tokens[i]?.value === "(" && !tokens[i].quoted) {
      const colListClose = findMatchingParen(tokens, i);
      if (colListClose !== -1 && isKeyword(tokens[colListClose + 1], "AS")) {
        i = colListClose + 1;
      } else {
        break;
      }
    }

    if (!isKeyword(tokens[i], "AS")) break;
    i += 1;

    const openParen = tokens[i];
    if (!openParen || openParen.value !== "(" || openParen.quoted) break;
    const closeIdx = findMatchingParen(tokens, i);

    const bodyTokens =
      closeIdx !== -1 ? tokens.slice(i + 1, closeIdx) : tokens.slice(i + 1);
    const bodyStart = openParen.end + stmtOffset;
    const bodyEnd =
      closeIdx !== -1 ? tokens[closeIdx].start + stmtOffset : fullSql.length;
    const defEnd =
      closeIdx !== -1 ? tokens[closeIdx].end + stmtOffset : fullSql.length;

    const visibleForBody = [...priorNames];
    if (isRecursive) {
      visibleForBody.push(nameTok.value);
    }

    ctes.push({
      name: nameTok.value,
      nameStart: nameTok.start + stmtOffset,
      nameEnd: nameTok.end + stmtOffset,
      bodyStart,
      bodyEnd,
      bodySql: fullSql.slice(bodyStart, bodyEnd),
      defEnd,
      isRecursive,
      visiblePriorCteNames: visibleForBody,
      bodyTokens,
      stmtOffset,
      statementSql,
    });

    priorNames.push(nameTok.value);

    if (closeIdx === -1) {
      i = tokens.length;
      break;
    }

    i = closeIdx + 1;
    if (tokens[i]?.value === "," && !tokens[i].quoted) {
      i += 1;
      continue;
    }
    break;
  }

  return { ctes, afterIndex: i };
}

interface SetOpBranch {
  tokens: SqlToken[];
  startOffset: number;
  endOffset: number;
}

function splitTopLevelSetOpBranches(
  tokens: SqlToken[],
  stmtOffset: number
): SetOpBranch[] {
  if (tokens.length === 0) return [];

  const branches: SetOpBranch[] = [];
  let branchStartIdx = 0;
  let depth = 0;
  let inSelectList = false;

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (!t.quoted && t.value === "(") {
      depth += 1;
      continue;
    }
    if (!t.quoted && t.value === ")") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth !== 0) continue;

    if (isKeyword(t, "SELECT")) {
      inSelectList = true;
      continue;
    }

    if (
      inSelectList &&
      (isKeyword(t, "FROM") ||
        isKeyword(t, "WHERE") ||
        isKeyword(t, "GROUP") ||
        isKeyword(t, "HAVING") ||
        isKeyword(t, "QUALIFY") ||
        isKeyword(t, "WINDOW") ||
        isKeyword(t, "ORDER") ||
        isKeyword(t, "LIMIT"))
    ) {
      inSelectList = false;
    }

    const isUnionOrIntersect =
      isKeyword(t, "UNION") || isKeyword(t, "INTERSECT");
    const isSetExcept = isKeyword(t, "EXCEPT") && !inSelectList;

    if (isUnionOrIntersect || isSetExcept) {
      if (i > branchStartIdx) {
        const slice = tokens.slice(branchStartIdx, i);
        branches.push({
          tokens: slice,
          startOffset: slice[0].start + stmtOffset,
          endOffset: slice[slice.length - 1].end + stmtOffset,
        });
      }
      let nextIdx = i + 1;
      if (
        isKeyword(tokens[nextIdx], "ALL") ||
        isKeyword(tokens[nextIdx], "DISTINCT")
      ) {
        nextIdx += 1;
      }
      branchStartIdx = nextIdx;
      inSelectList = false;
      i = nextIdx - 1;
    }
  }

  if (branchStartIdx < tokens.length) {
    const slice = tokens.slice(branchStartIdx);
    branches.push({
      tokens: slice,
      startOffset: slice[0].start + stmtOffset,
      endOffset: slice[slice.length - 1].end + stmtOffset,
    });
  }

  return branches;
}

function readDottedTableOrCteName(
  tokens: SqlToken[],
  startIdx: number
): { parts: string[]; nextIdx: number } | null {
  const first = tokens[startIdx];
  if (!isIdentToken(first)) return null;

  // Backticked `proj.ds.tbl` or `ds.tbl`
  if (first.quoted && first.value.includes(".")) {
    const parts = first.value.split(".").filter(Boolean);
    if (parts.length >= 2) {
      return { parts, nextIdx: startIdx + 1 };
    }
  }

  // Reconstruct segments separated by `.` (allowing unquoted hyphenated project IDs like acme-prod.ds.tbl)
  const parts: string[] = [];
  let i = startIdx;

  while (i < tokens.length) {
    const cur = tokens[i];
    if (!isIdentToken(cur)) break;

    let segment = cur.value;
    let segEnd = cur.end;
    i += 1;

    // Merge contiguous `-word` chunks if unquoted (e.g., `acme-prod`) when followed by `.` or already in a dotted name
    if (!cur.quoted) {
      let look = i;
      let merged = segment;
      let mergedEnd = segEnd;
      let hasHyphen = false;
      while (
        look + 1 < tokens.length &&
        tokens[look].value === "-" &&
        tokens[look].start === mergedEnd &&
        (tokens[look + 1].kind === "word" || tokens[look + 1].kind === "number") &&
        tokens[look + 1].start === tokens[look].end
      ) {
        hasHyphen = true;
        merged += "-" + tokens[look + 1].value;
        mergedEnd = tokens[look + 1].end;
        look += 2;
      }
      if (hasHyphen && tokens[look]?.value === ".") {
        segment = merged;
        i = look;
      }
    }

    if (cur.quoted && segment.includes(".")) {
      parts.push(...segment.split(".").filter(Boolean));
    } else {
      parts.push(segment);
    }

    if (tokens[i]?.value === "." && !tokens[i].quoted) {
      i += 1;
      continue;
    }
    break;
  }

  if (parts.length === 0) return null;
  return { parts, nextIdx: i };
}

function parseOptionalAlias(
  tokens: SqlToken[],
  startIdx: number
): { alias: string | null; nextIdx: number } {
  let i = startIdx;
  if (isKeyword(tokens[i], "AS")) {
    const candidate = tokens[i + 1];
    if (isIdentToken(candidate)) {
      return { alias: candidate.value, nextIdx: i + 2 };
    }
    return { alias: null, nextIdx: i + 1 };
  }

  const candidate = tokens[i];
  if (
    isIdentToken(candidate) &&
    (candidate.quoted || !RESERVED_POST_TABLE.has(candidate.upper))
  ) {
    return { alias: candidate.value, nextIdx: i + 1 };
  }
  return { alias: null, nextIdx: i };
}

function parseFromSources(
  tokens: SqlToken[],
  fullSql: string,
  statementSql: string,
  stmtOffset: number,
  visibleCteNames: Set<string>,
  visibleCtesOrdered: CteDefinition[],
  defaultProjectId?: string | null
): QuerySourceRef[] {
  const sources: QuerySourceRef[] = [];
  let depth = 0;
  let i = 0;

  const trimmedDefaultProject = defaultProjectId?.trim() || null;

  const parseSingleSourceAt = (idx: number): number => {
    let cursor = idx;
    const tok = tokens[cursor];
    if (!tok) return cursor;

    // Skip LATERAL keyword if present
    if (isKeyword(tok, "LATERAL")) {
      cursor += 1;
    }

    const curTok = tokens[cursor];
    if (!curTok) return cursor;

    // Subquery: (SELECT ...) or (WITH ...)
    if (curTok.value === "(" && !curTok.quoted) {
      const closeIdx = findMatchingParen(tokens, cursor);
      const bodyTokens =
        closeIdx !== -1
          ? tokens.slice(cursor + 1, closeIdx)
          : tokens.slice(cursor + 1);
      const bodyStart = curTok.end + stmtOffset;
      const bodyEnd =
        closeIdx !== -1 ? tokens[closeIdx].start + stmtOffset : fullSql.length;
      let nextIdx = closeIdx !== -1 ? closeIdx + 1 : tokens.length;
      const { alias, nextIdx: afterAlias } = parseOptionalAlias(tokens, nextIdx);
      nextIdx = afterAlias;

      if (
        isKeyword(bodyTokens[0], "SELECT") ||
        isKeyword(bodyTokens[0], "WITH") ||
        bodyTokens[0]?.value === "("
      ) {
        sources.push({
          kind: "subquery",
          alias,
          bodySql: fullSql.slice(bodyStart, bodyEnd),
          visibleCteNames: visibleCtesOrdered.map((c) => c.name),
          bodyTokens,
          stmtOffset,
          statementSql,
        });
      }
      return nextIdx;
    }

    // Skip UNNEST(...)
    if (isKeyword(curTok, "UNNEST") && tokens[cursor + 1]?.value === "(") {
      const closeIdx = findMatchingParen(tokens, cursor + 1);
      let nextIdx = closeIdx !== -1 ? closeIdx + 1 : tokens.length;
      const { nextIdx: afterAlias } = parseOptionalAlias(tokens, nextIdx);
      nextIdx = afterAlias;
      if (isKeyword(tokens[nextIdx], "WITH") && isKeyword(tokens[nextIdx + 1], "OFFSET")) {
        nextIdx += 2;
        const { nextIdx: afterOffsetAlias } = parseOptionalAlias(tokens, nextIdx);
        nextIdx = afterOffsetAlias;
      }
      return nextIdx;
    }

    const dotted = readDottedTableOrCteName(tokens, cursor);
    if (!dotted) return cursor + 1;

    const { parts, nextIdx: afterName } = dotted;

    // Skip table-valued functions like `EXTERNAL_QUERY(...)` or `ML.PREDICT(...)`
    if (tokens[afterName]?.value === "(" && !tokens[afterName].quoted) {
      const closeIdx = findMatchingParen(tokens, afterName);
      let nextIdx = closeIdx !== -1 ? closeIdx + 1 : tokens.length;
      const { nextIdx: afterAlias } = parseOptionalAlias(tokens, nextIdx);
      return afterAlias;
    }

    const { alias, nextIdx: afterAlias } = parseOptionalAlias(tokens, afterName);

    if (parts.length === 3) {
      sources.push({
        kind: "table",
        projectId: parts[0],
        datasetId: parts[1],
        tableName: parts[2],
        alias,
      });
    } else if (parts.length === 2) {
      if (trimmedDefaultProject && !parts[0].includes("-")) {
        sources.push({
          kind: "table",
          projectId: trimmedDefaultProject,
          datasetId: parts[0],
          tableName: parts[1],
          alias,
        });
      }
    } else if (parts.length === 1) {
      const singleName = parts[0];
      const lower = singleName.toLowerCase();
      if (visibleCteNames.has(lower)) {
        const matched = [...visibleCtesOrdered]
          .reverse()
          .find((c) => c.name.toLowerCase() === lower);
        sources.push({
          kind: "cte",
          cteName: matched ? matched.name : singleName,
          alias,
        });
      }
    }

    return afterAlias;
  };

  while (i < tokens.length) {
    const t = tokens[i];
    if (!t.quoted && t.value === "(") {
      depth += 1;
      i += 1;
      continue;
    }
    if (!t.quoted && t.value === ")") {
      depth = Math.max(0, depth - 1);
      i += 1;
      continue;
    }
    if (depth !== 0) {
      i += 1;
      continue;
    }

    if (isKeyword(t, "FROM")) {
      i += 1;
      while (i < tokens.length) {
        if (tokens[i].quoted === false && tokens[i].value === ";") break;
        if (FROM_CLAUSE_END_KEYWORDS.has(tokens[i].upper) && !tokens[i].quoted) {
          break;
        }
        if (
          isKeyword(tokens[i], "JOIN") ||
          (JOIN_MODIFIER_KEYWORDS.has(tokens[i].upper) && !tokens[i].quoted)
        ) {
          break;
        }
        i = parseSingleSourceAt(i);

        // Skip optional table modifiers like FOR SYSTEM_TIME AS OF ... / TABLESAMPLE ...
        while (
          i < tokens.length &&
          (isKeyword(tokens[i], "FOR") || isKeyword(tokens[i], "TABLESAMPLE"))
        ) {
          if (isKeyword(tokens[i], "TABLESAMPLE")) {
            i += 1;
            if (isKeyword(tokens[i], "SYSTEM")) i += 1;
            if (tokens[i]?.value === "(") {
              const close = findMatchingParen(tokens, i);
              i = close !== -1 ? close + 1 : tokens.length;
            }
          } else {
            break;
          }
        }

        if (tokens[i]?.value === "," && !tokens[i].quoted) {
          i += 1;
          continue;
        }
        break;
      }
      continue;
    }

    if (isKeyword(t, "JOIN")) {
      i = parseSingleSourceAt(i + 1);
      continue;
    }

    i += 1;
  }

  return sources;
}

interface SelectListInfo {
  selectRange: { startOffset: number; endOffset: number } | null;
  items: Array<{ tokens: SqlToken[]; startIdx: number; endIdx: number }>;
}

function extractSelectList(
  tokens: SqlToken[],
  stmtOffset: number
): SelectListInfo {
  // Find first top-level SELECT
  let selectIdx = -1;
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (!t.quoted && t.value === "(") depth += 1;
    else if (!t.quoted && t.value === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && isKeyword(t, "SELECT")) {
      selectIdx = i;
      break;
    }
  }
  if (selectIdx === -1) {
    return { selectRange: null, items: [] };
  }

  let listStart = selectIdx + 1;
  if (isKeyword(tokens[listStart], "ALL") || isKeyword(tokens[listStart], "DISTINCT")) {
    listStart += 1;
  }
  if (
    isKeyword(tokens[listStart], "AS") &&
    (isKeyword(tokens[listStart + 1], "STRUCT") ||
      isKeyword(tokens[listStart + 1], "VALUE"))
  ) {
    listStart += 2;
  }

  let listEnd = tokens.length;
  depth = 0;
  for (let i = listStart; i < tokens.length; i++) {
    const t = tokens[i];
    if (!t.quoted && t.value === "(") {
      depth += 1;
      continue;
    }
    if (!t.quoted && t.value === ")") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth !== 0) continue;

    if (!t.quoted && t.value === ";") {
      listEnd = i;
      break;
    }
    if (!t.quoted && t.kind === "word" && CLAUSE_END_KEYWORDS.has(t.upper)) {
      if (t.upper === "EXCEPT" && tokens[i + 1]?.value === "(") {
        // BigQuery `SELECT * EXCEPT (...)` stays inside the SELECT list
        continue;
      }
      listEnd = i;
      break;
    }
  }

  const selectStartOffset = tokens[selectIdx].start + stmtOffset;
  const selectEndOffset =
    listEnd < tokens.length
      ? tokens[listEnd].start + stmtOffset
      : tokens[tokens.length - 1].end + stmtOffset;

  const items: Array<{ tokens: SqlToken[]; startIdx: number; endIdx: number }> = [];
  let itemStart = listStart;
  depth = 0;
  for (let i = listStart; i < listEnd; i++) {
    const t = tokens[i];
    if (!t.quoted && t.value === "(") depth += 1;
    else if (!t.quoted && t.value === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && !t.quoted && t.value === ",") {
      if (i > itemStart) {
        items.push({
          tokens: tokens.slice(itemStart, i),
          startIdx: itemStart,
          endIdx: i,
        });
      }
      itemStart = i + 1;
    }
  }
  if (listEnd > itemStart) {
    items.push({
      tokens: tokens.slice(itemStart, listEnd),
      startIdx: itemStart,
      endIdx: listEnd,
    });
  }

  return {
    selectRange: { startOffset: selectStartOffset, endOffset: selectEndOffset },
    items,
  };
}

function parseWildcardProjectionItem(
  itemTokens: SqlToken[],
  fullSql: string,
  stmtOffset: number
): WildcardProjection | null {
  if (itemTokens.length === 0) return null;

  let qualifier: string | null = null;
  let afterStarIdx = -1;

  if (itemTokens[0].value === "*" && !itemTokens[0].quoted) {
    afterStarIdx = 1;
  } else if (
    itemTokens.length >= 3 &&
    isIdentToken(itemTokens[0]) &&
    itemTokens[1].value === "." &&
    !itemTokens[1].quoted &&
    itemTokens[2].value === "*" &&
    !itemTokens[2].quoted
  ) {
    qualifier = itemTokens[0].value;
    afterStarIdx = 3;
  } else {
    return null;
  }

  const exceptColumns: string[] = [];
  const replaceItems: WildcardReplaceItem[] = [];
  let i = afterStarIdx;

  while (i < itemTokens.length) {
    if (
      isKeyword(itemTokens[i], "EXCEPT") &&
      itemTokens[i + 1]?.value === "(" &&
      !itemTokens[i + 1].quoted
    ) {
      const closeIdx = findMatchingParen(itemTokens, i + 1);
      if (closeIdx === -1) return null;
      const inner = itemTokens.slice(i + 2, closeIdx);
      for (const tok of inner) {
        if (isIdentToken(tok)) {
          exceptColumns.push(tok.value);
        }
      }
      i = closeIdx + 1;
      continue;
    }

    if (
      isKeyword(itemTokens[i], "REPLACE") &&
      itemTokens[i + 1]?.value === "(" &&
      !itemTokens[i + 1].quoted
    ) {
      const closeIdx = findMatchingParen(itemTokens, i + 1);
      if (closeIdx === -1) return null;
      const inner = itemTokens.slice(i + 2, closeIdx);
      // Split inner by top-level commas
      let partStart = 0;
      let depth = 0;
      const pushReplacePart = (s: number, e: number) => {
        const part = inner.slice(s, e);
        if (part.length >= 3) {
          const asTok = part[part.length - 2];
          const colTok = part[part.length - 1];
          if (isKeyword(asTok, "AS") && isIdentToken(colTok)) {
            const exprStart = part[0].start + stmtOffset;
            const exprEnd = part[part.length - 3].end + stmtOffset;
            replaceItems.push({
              columnName: colTok.value,
              exprSql: fullSql.slice(exprStart, exprEnd).trim(),
            });
          }
        }
      };
      for (let k = 0; k < inner.length; k++) {
        if (!inner[k].quoted && inner[k].value === "(") depth += 1;
        else if (!inner[k].quoted && inner[k].value === ")") {
          depth = Math.max(0, depth - 1);
        } else if (depth === 0 && !inner[k].quoted && inner[k].value === ",") {
          pushReplacePart(partStart, k);
          partStart = k + 1;
        }
      }
      if (partStart < inner.length) {
        pushReplacePart(partStart, inner.length);
      }
      i = closeIdx + 1;
      continue;
    }

    // Unexpected extra tokens after * (e.g. invalid syntax)
    return null;
  }

  return {
    startOffset: itemTokens[0].start + stmtOffset,
    endOffset: itemTokens[itemTokens.length - 1].end + stmtOffset,
    qualifier,
    exceptColumns,
    replaceItems,
  };
}

interface ParsedColumnAlias {
  outputName: string | null;
  /** When the expression is simply `col`, `t.col`, or `t.struct.field`, capture source qualifier & col path. */
  sourceRef: { qualifier: string | null; columnPath: string } | null;
}

const PRE_ALIAS_EXPRESSION_KEYWORDS = new Set([
  "END",
  "NULL",
  "TRUE",
  "FALSE",
]);

function canEndExpression(tok: SqlToken): boolean {
  if (tok.kind === "number" || tok.kind === "string" || tok.kind === "ident") {
    return true;
  }
  if (!tok.quoted && (tok.value === ")" || tok.value === "]")) {
    return true;
  }
  if (tok.kind === "word") {
    return (
      PRE_ALIAS_EXPRESSION_KEYWORDS.has(tok.upper) ||
      !NON_ALIAS_KEYWORDS.has(tok.upper)
    );
  }
  return false;
}

function parseDottedColumnRef(tokens: SqlToken[]): {
  qualifier: string | null;
  columnPath: string;
} | null {
  if (tokens.length === 0) return null;
  const parts: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (i % 2 === 0) {
      if (!isIdentToken(tokens[i])) return null;
      parts.push(tokens[i].value);
    } else {
      if (tokens[i].value !== "." || tokens[i].quoted) return null;
    }
  }
  if (parts.length === 0) return null;
  if (parts.length === 1) {
    return { qualifier: null, columnPath: parts[0] };
  }
  return {
    qualifier: parts[0],
    columnPath: parts.slice(1).join("."),
  };
}

function parseProjectionColumnName(itemTokens: SqlToken[]): ParsedColumnAlias {
  if (itemTokens.length === 0) {
    return { outputName: null, sourceRef: null };
  }

  // 1. Explicit `... AS alias` at top level (last two tokens)
  if (itemTokens.length >= 3) {
    const asTok = itemTokens[itemTokens.length - 2];
    const aliasTok = itemTokens[itemTokens.length - 1];
    if (isKeyword(asTok, "AS") && isIdentToken(aliasTok)) {
      const exprTokens = itemTokens.slice(0, itemTokens.length - 2);
      return {
        outputName: aliasTok.value,
        sourceRef: parseDottedColumnRef(exprTokens),
      };
    }
  }

  // 2. Simple dotted column reference (`col`, `t.col`, `t.struct.field`)
  const dotted = parseDottedColumnRef(itemTokens);
  if (dotted) {
    const segments = dotted.columnPath.split(".");
    const leaf = segments[segments.length - 1];
    const firstTok = itemTokens[0];
    if (
      itemTokens.length === 1 &&
      !firstTok.quoted &&
      NON_ALIAS_KEYWORDS.has(firstTok.upper)
    ) {
      return { outputName: null, sourceRef: null };
    }
    return {
      outputName: leaf,
      sourceRef: dotted,
    };
  }

  // 3. Implicit trailing alias (`SUM(x) total`, `1 A`, `CASE WHEN ... END flag`)
  if (itemTokens.length >= 2) {
    const lastTok = itemTokens[itemTokens.length - 1];
    const prevTok = itemTokens[itemTokens.length - 2];
    if (
      isIdentToken(lastTok) &&
      (lastTok.quoted || !NON_ALIAS_KEYWORDS.has(lastTok.upper)) &&
      canEndExpression(prevTok)
    ) {
      const exprTokens = itemTokens.slice(0, itemTokens.length - 1);
      return {
        outputName: lastTok.value,
        sourceRef: parseDottedColumnRef(exprTokens),
      };
    }
  }

  return { outputName: null, sourceRef: null };
}

function findEnclosingQueryParen(
  tokens: SqlToken[],
  stmtOffset: number,
  cursorOffset: number
): { bodyTokens: SqlToken[] } | null {
  let best: { span: number; bodyTokens: SqlToken[] } | null = null;

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.value !== "(" || t.quoted) continue;
    const closeIdx = findMatchingParen(tokens, i);
    const bodyStart = t.end + stmtOffset;
    const bodyEnd =
      closeIdx !== -1 ? tokens[closeIdx].start + stmtOffset : Number.MAX_SAFE_INTEGER;
    if (cursorOffset < bodyStart || cursorOffset > bodyEnd) {
      if (closeIdx !== -1) i = closeIdx;
      continue;
    }

    const inner =
      closeIdx !== -1 ? tokens.slice(i + 1, closeIdx) : tokens.slice(i + 1);
    const firstInner = inner[0];
    const looksLikeQuery =
      isKeyword(firstInner, "SELECT") ||
      isKeyword(firstInner, "WITH") ||
      firstInner?.value === "(";

    if (looksLikeQuery) {
      const span = bodyEnd - bodyStart;
      if (!best || span < best.span) {
        best = { span, bodyTokens: inner };
      }
    }
  }

  return best ? { bodyTokens: best.bodyTokens } : null;
}

export function parseCtesAndScope(
  fullSql: string,
  cursorOffset: number,
  defaultProjectId?: string | null
): SqlScopeAnalysis {
  const stmt = getStatementAtOffset(fullSql, cursorOffset);
  const statementSql = stmt ? stmt.sql : fullSql;
  const stmtOffset = stmt ? stmt.startOffset : 0;
  const clampedCursor = Math.max(0, Math.min(cursorOffset, fullSql.length));

  const rootTokens = tokenizeBigQuerySql(statementSql);
  const queryStartIdx = findQueryStartIndex(rootTokens);
  const rootQueryTokens = rootTokens.slice(queryStartIdx);

  const visibleCtes: CteDefinition[] = [];
  const allCtes: CteDefinition[] = [];

  const descendScope = (
    scopeTokens: SqlToken[],
    currentVisible: CteDefinition[]
  ): {
    finalTokens: SqlToken[];
    finalVisible: CteDefinition[];
  } => {
    let workingTokens = scopeTokens;
    let workingVisible = [...currentVisible];

    // Strip wrapping parens around a full query expression `(WITH ... SELECT ...)`
    while (
      workingTokens.length >= 2 &&
      workingTokens[0].value === "(" &&
      !workingTokens[0].quoted
    ) {
      const close = findMatchingParen(workingTokens, 0);
      if (close === workingTokens.length - 1) {
        workingTokens = workingTokens.slice(1, close);
      } else {
        break;
      }
    }

    if (isKeyword(workingTokens[0], "WITH")) {
      const parsed = parseWithClause(
        workingTokens,
        0,
        fullSql,
        statementSql,
        stmtOffset,
        workingVisible.map((c) => c.name)
      );
      allCtes.push(...parsed.ctes);

      for (let k = 0; k < parsed.ctes.length; k++) {
        const cte = parsed.ctes[k];
        if (clampedCursor >= cte.bodyStart && clampedCursor <= cte.bodyEnd) {
          const prior = parsed.ctes.slice(0, k);
          const nextVisible = cte.isRecursive
            ? [...workingVisible, ...prior, cte]
            : [...workingVisible, ...prior];
          return descendScope(cte.bodyTokens, nextVisible);
        }
      }

      workingVisible = [...workingVisible, ...parsed.ctes];
      workingTokens = workingTokens.slice(parsed.afterIndex);
    }

    // Check if cursor is inside a nested query-subquery `(...)` inside this body
    const enclosing = findEnclosingQueryParen(
      workingTokens,
      stmtOffset,
      clampedCursor
    );
    if (enclosing) {
      return descendScope(enclosing.bodyTokens, workingVisible);
    }

    return { finalTokens: workingTokens, finalVisible: workingVisible };
  };

  const { finalTokens, finalVisible } = descendScope(rootQueryTokens, []);

  // Deduplicate visibleCtes keeping innermost shadowing definition in declaration order
  const dedupedVisible: CteDefinition[] = [];
  const seenVisible = new Set<string>();
  for (let i = finalVisible.length - 1; i >= 0; i--) {
    const key = finalVisible[i].name.toLowerCase();
    if (!seenVisible.has(key)) {
      seenVisible.add(key);
      dedupedVisible.push(finalVisible[i]);
    }
  }
  dedupedVisible.reverse();
  visibleCtes.push(...dedupedVisible);

  // Pick the active set-op branch containing cursorOffset
  const branches = splitTopLevelSetOpBranches(finalTokens, stmtOffset);
  let activeBranchTokens = finalTokens;
  if (branches.length > 0) {
    let chosen = branches[0];
    for (const br of branches) {
      if (clampedCursor >= br.startOffset && clampedCursor <= br.endOffset) {
        chosen = br;
        break;
      }
      if (clampedCursor >= br.startOffset) {
        chosen = br;
      }
    }
    activeBranchTokens = chosen.tokens;
  }

  const visibleNameSet = new Set(visibleCtes.map((c) => c.name.toLowerCase()));
  const activeSources = parseFromSources(
    activeBranchTokens,
    fullSql,
    statementSql,
    stmtOffset,
    visibleNameSet,
    visibleCtes,
    defaultProjectId
  );

  const selectInfo = extractSelectList(activeBranchTokens, stmtOffset);
  const activeWildcards: WildcardProjection[] = [];
  for (const item of selectInfo.items) {
    const wc = parseWildcardProjectionItem(item.tokens, fullSql, stmtOffset);
    if (wc) {
      activeWildcards.push(wc);
    }
  }

  return {
    statementSql,
    statementStartOffset: stmtOffset,
    visibleCtes,
    allCtes,
    activeSources,
    activeSelectRange: selectInfo.selectRange,
    activeWildcards,
  };
}

function tableKey(projectId: string, datasetId: string, tableName: string): string {
  return `${projectId}.${datasetId}.${tableName}`;
}

export function resolveSourceColumns(
  source: QuerySourceRef,
  cteColumnsMap: Map<string, ResolvedColumn[]>,
  tableColumnsByKey: Record<string, CachedColumnInfo[]>,
  defaultProjectId?: string | null
): ResolvedColumn[] {
  if (source.kind === "table") {
    const key = tableKey(source.projectId, source.datasetId, source.tableName);
    const cols = tableColumnsByKey[key] ?? [];
    return cols.map((col, idx) => ({
      name: col.columnPath,
      isNested: col.columnPath.includes("."),
      dataType: col.dataType || null,
      mode: col.mode || null,
      description: col.description ?? null,
      sourceName: source.tableName,
      sourceKind: "table" as const,
      ordinalPos:
        typeof col.ordinalPos === "number" && Number.isFinite(col.ordinalPos)
          ? col.ordinalPos
          : idx,
    }));
  }

  if (source.kind === "cte") {
    const cols = cteColumnsMap.get(source.cteName.toLowerCase()) ?? [];
    return cols.map((col, idx) => ({
      ...col,
      sourceName: source.cteName,
      sourceKind: "cte" as const,
      ordinalPos: idx,
    }));
  }

  // Subquery source
  return resolveSelectBodyColumns(
    source.bodyTokens,
    source.statementSql,
    0,
    new Set(source.visibleCteNames.map((n) => n.toLowerCase())),
    [],
    cteColumnsMap,
    tableColumnsByKey,
    defaultProjectId,
    source.alias ?? "subquery",
    "subquery"
  );
}

function matchesSourceQualifier(source: QuerySourceRef, qualifier: string): boolean {
  const target = qualifier.toLowerCase();
  if (source.alias && source.alias.toLowerCase() === target) return true;
  if (source.kind === "cte") {
    return source.cteName.toLowerCase() === target;
  }
  if (source.kind === "table") {
    return source.tableName.toLowerCase() === target;
  }
  return false;
}

export function applyWildcardModifiers(
  sourceCols: ResolvedColumn[],
  wildcard: WildcardProjection,
  sourceName: string,
  sourceKind: "table" | "cte" | "subquery"
): ResolvedColumn[] {
  const exceptSet = new Set(wildcard.exceptColumns.map((c) => c.toLowerCase()));
  const replaceMap = new Map(
    wildcard.replaceItems.map((r) => [r.columnName.toLowerCase(), r])
  );

  const out: ResolvedColumn[] = [];
  for (const col of sourceCols) {
    const rootLower = col.name.split(".")[0].toLowerCase();
    if (exceptSet.has(rootLower)) continue;

    if (replaceMap.has(rootLower)) {
      // Keep the replaced top-level column in its original ordinal position, drop stale nested sub-paths
      if (!col.isNested) {
        out.push({
          ...col,
          dataType: null,
          mode: null,
          sourceName,
          sourceKind,
        });
      }
      continue;
    }

    out.push({
      ...col,
      sourceName,
      sourceKind,
    });
  }
  return out;
}

function resolveSelectBodyColumns(
  bodyTokens: SqlToken[],
  rawSqlForOffsets: string,
  stmtOffset: number,
  visibleCteNameSet: Set<string>,
  visibleCtesOrdered: CteDefinition[],
  cteColumnsMap: Map<string, ResolvedColumn[]>,
  tableColumnsByKey: Record<string, CachedColumnInfo[]>,
  defaultProjectId: string | null | undefined,
  ownerName: string,
  ownerKind: "cte" | "subquery"
): ResolvedColumn[] {
  let workingTokens = bodyTokens;

  while (
    workingTokens.length >= 2 &&
    workingTokens[0].value === "(" &&
    !workingTokens[0].quoted
  ) {
    const close = findMatchingParen(workingTokens, 0);
    if (close === workingTokens.length - 1) {
      workingTokens = workingTokens.slice(1, close);
    } else {
      break;
    }
  }

  let localVisibleOrdered = [...visibleCtesOrdered];
  const localVisibleNames = new Set(visibleCteNameSet);
  const localCteColumnsMap = new Map(cteColumnsMap);

  if (isKeyword(workingTokens[0], "WITH")) {
    const parsed = parseWithClause(
      workingTokens,
      0,
      rawSqlForOffsets,
      rawSqlForOffsets,
      stmtOffset,
      Array.from(localVisibleNames)
    );
    for (const nestedCte of parsed.ctes) {
      const nestedCols = resolveSelectBodyColumns(
        nestedCte.bodyTokens,
        rawSqlForOffsets,
        stmtOffset,
        new Set(nestedCte.visiblePriorCteNames.map((n) => n.toLowerCase())),
        localVisibleOrdered,
        localCteColumnsMap,
        tableColumnsByKey,
        defaultProjectId,
        nestedCte.name,
        "cte"
      );
      localCteColumnsMap.set(nestedCte.name.toLowerCase(), nestedCols);
      localVisibleOrdered.push(nestedCte);
      localVisibleNames.add(nestedCte.name.toLowerCase());
    }
    workingTokens = workingTokens.slice(parsed.afterIndex);
  }

  // BigQuery UNION/INTERSECT/EXCEPT inherits schema from its first SELECT branch
  const branches = splitTopLevelSetOpBranches(workingTokens, stmtOffset);
  const firstBranch = branches.length > 0 ? branches[0].tokens : workingTokens;

  const sources = parseFromSources(
    firstBranch,
    rawSqlForOffsets,
    rawSqlForOffsets,
    stmtOffset,
    localVisibleNames,
    localVisibleOrdered,
    defaultProjectId
  );

  const selectInfo = extractSelectList(firstBranch, stmtOffset);
  const resolved: ResolvedColumn[] = [];
  const seenNames = new Set<string>();

  const pushResolved = (col: ResolvedColumn) => {
    const lower = col.name.toLowerCase();
    if (seenNames.has(lower)) return;
    seenNames.add(lower);
    resolved.push({
      ...col,
      sourceName: ownerName,
      sourceKind: ownerKind,
      ordinalPos: resolved.length,
    });
  };

  for (const item of selectInfo.items) {
    const wildcard = parseWildcardProjectionItem(
      item.tokens,
      rawSqlForOffsets,
      stmtOffset
    );
    if (wildcard) {
      const targetSources = wildcard.qualifier
        ? sources.filter((s) => matchesSourceQualifier(s, wildcard.qualifier!))
        : sources;

      for (const src of targetSources) {
        const srcCols = resolveSourceColumns(
          src,
          localCteColumnsMap,
          tableColumnsByKey,
          defaultProjectId
        );
        const expanded = applyWildcardModifiers(
          srcCols,
          wildcard,
          ownerName,
          ownerKind
        );
        for (const col of expanded) {
          pushResolved(col);
        }
      }
      continue;
    }

    const parsed = parseProjectionColumnName(item.tokens);
    if (!parsed.outputName) continue;

    let inherited: ResolvedColumn | undefined;
    if (parsed.sourceRef) {
      const targetPath = parsed.sourceRef.columnPath.toLowerCase();
      const candidateSources = parsed.sourceRef.qualifier
        ? sources.filter((s) =>
            matchesSourceQualifier(s, parsed.sourceRef!.qualifier!)
          )
        : sources;

      for (const src of candidateSources) {
        const srcCols = resolveSourceColumns(
          src,
          localCteColumnsMap,
          tableColumnsByKey,
          defaultProjectId
        );
        inherited = srcCols.find((c) => c.name.toLowerCase() === targetPath);
        if (inherited) break;
      }
    }

    pushResolved({
      name: parsed.outputName,
      isNested: false,
      dataType: inherited?.dataType ?? null,
      mode: inherited?.mode ?? null,
      description: inherited?.description ?? null,
      sourceName: ownerName,
      sourceKind: ownerKind,
      ordinalPos: resolved.length,
    });
  }

  return resolved;
}

export function resolveCteColumnsMap(
  ctes: CteDefinition[],
  tableColumnsByKey: Record<string, CachedColumnInfo[]>,
  defaultProjectId?: string | null
): Map<string, ResolvedColumn[]> {
  const cteColumnsMap = new Map<string, ResolvedColumn[]>();
  const resolving = new Set<string>();
  const orderedPrior: CteDefinition[] = [];

  for (const cte of ctes) {
    const key = cte.name.toLowerCase();
    if (resolving.has(key)) continue;
    resolving.add(key);

    const visiblePrior = orderedPrior.filter((prior) =>
      cte.visiblePriorCteNames.some(
        (n) => n.toLowerCase() === prior.name.toLowerCase()
      )
    );

    const cols = resolveSelectBodyColumns(
      cte.bodyTokens,
      cte.statementSql,
      0,
      new Set(cte.visiblePriorCteNames.map((n) => n.toLowerCase())),
      visiblePrior,
      cteColumnsMap,
      tableColumnsByKey,
      defaultProjectId,
      cte.name,
      "cte"
    );

    cteColumnsMap.set(key, cols);
    resolving.delete(key);
    orderedPrior.push(cte);
  }

  return cteColumnsMap;
}

/**
 * Collects all physical BigQuery tables referenced inside the statement (including
 * inside CTEs) so metadata batch queries and prefetchers can load their columns.
 */
export function collectStatementTableTuples(
  statementSql: string,
  defaultProjectId?: string | null
): TableTuple[] {
  const refs = extractReferencedTables(statementSql, defaultProjectId);
  const out: TableTuple[] = [];
  const seen = new Set<string>();
  for (const r of refs) {
    if (r.tableName.includes("*")) continue;
    const key = tableKey(r.projectId, r.datasetId, r.tableName);
    if (!seen.has(key)) {
      seen.add(key);
      out.push({
        projectId: r.projectId,
        datasetId: r.datasetId,
        tableName: r.tableName,
      });
    }
  }
  return out;
}
