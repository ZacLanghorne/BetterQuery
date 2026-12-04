import type { DryRunResponse } from "../types/ipc";

export interface RestrictedColumnIssue {
  policyTag: string;
  fullColumnRef: string;
  tableRef: string | null;
  columnPath: string;
  columnName: string;
  topLevelColumn: string;
  rawMessage: string;
}

export interface RestrictedColumnSpan {
  issue: RestrictedColumnIssue;
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
  matchedViaWildcard: boolean;
}

export interface PolicyTagGroup {
  policyTag: string;
  issues: RestrictedColumnIssue[];
}

export function collectDryRunErrorText(
  dryRunError: string | null | undefined,
  dryRun: DryRunResponse | null | undefined
): string | null {
  const direct = dryRunError?.trim();
  if (direct) return direct;

  if (!dryRun || dryRun.valid || dryRun.diagnostics.length === 0) {
    return null;
  }

  const seen = new Set<string>();
  const lines: string[] = [];

  for (const diag of dryRun.diagnostics) {
    const msg = diag.message?.trim();
    if (!msg) continue;

    let formatted = msg;
    if (diag.line !== null && diag.column !== null) {
      const locToken = `[${diag.line}:${diag.column}]`;
      if (!msg.includes(locToken)) {
        formatted = `${locToken} ${msg}`;
      }
    }

    if (!seen.has(formatted)) {
      seen.add(formatted);
      lines.push(formatted);
    }
  }

  return lines.length > 0 ? lines.join("\n") : null;
}

const POLICY_TAG_CLAUSE_REGEX =
  /policy\s+tags?\s+((?:"[^"\r\n]+"|'[^'\r\n]+')(?:\s*(?:,|\band\b)\s*(?:"[^"\r\n]+"|'[^'\r\n]+'))*)\s+on\s+columns?\s+([^\r\n;]+?)(?=(?:\s+at\s+\[\d+:\d+\]|\s+(?:Access Denied:|User\b|BigQuery\b|Please\b)|[;\r\n]|$))/gi;

const QUOTED_TAG_REGEX = /"([^"\r\n]+)"|'([^'\r\n]+)'/g;
const VALID_COLUMN_REF_REGEX = /^[A-Za-z0-9_$-]+(?:[:.][A-Za-z0-9_$-]+)*$/;

export function parseRestrictedColumnErrors(
  input: string | string[] | null | undefined
): RestrictedColumnIssue[] {
  if (!input) return [];

  const inputs = Array.isArray(input) ? input : [input];
  const seen = new Set<string>();
  const results: RestrictedColumnIssue[] = [];

  for (const rawText of inputs) {
    const text = rawText?.trim();
    if (!text) continue;

    POLICY_TAG_CLAUSE_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = POLICY_TAG_CLAUSE_REGEX.exec(text)) !== null) {
      const tagsRaw = match[1];
      const colsRaw = match[2];
      const policyTags = extractQuotedTags(tagsRaw);
      if (policyTags.length === 0) continue;

      const policyTag = policyTags.join(", ");
      const columnRefs = splitColumnReferenceList(colsRaw);

      for (const fullColumnRef of columnRefs) {
        const key = `${fullColumnRef.toLowerCase()}::${policyTag.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const parsed = splitColumnRefParts(fullColumnRef);
        results.push({
          policyTag,
          fullColumnRef,
          tableRef: parsed.tableRef,
          columnPath: parsed.columnPath,
          columnName: parsed.columnName,
          topLevelColumn: parsed.topLevelColumn,
          rawMessage: text,
        });
      }
    }
  }

  return results;
}

function extractQuotedTags(tagsRaw: string): string[] {
  const tags: string[] = [];
  QUOTED_TAG_REGEX.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = QUOTED_TAG_REGEX.exec(tagsRaw)) !== null) {
    const val = (m[1] ?? m[2] ?? "").trim();
    if (val && !tags.includes(val)) {
      tags.push(val);
    }
  }
  return tags;
}

function splitColumnReferenceList(colsRaw: string): string[] {
  // Trim any trailing sentence tail after an isolated period followed by space (defensive)
  const parts: string[] = [];
  let current = "";
  let inBacktick = false;

  for (let i = 0; i < colsRaw.length; i++) {
    const ch = colsRaw[i];
    if (ch === "`") {
      inBacktick = !inBacktick;
      current += ch;
      continue;
    }
    if (!inBacktick && ch === ",") {
      if (current.trim()) parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());

  const expanded: string[] = [];
  for (const part of parts) {
    // Split on standalone `and` outside backticks
    const subParts = splitOutsideBackticksByAnd(part);
    for (const sub of subParts) {
      const cleaned = cleanColumnRefToken(sub);
      if (cleaned && VALID_COLUMN_REF_REGEX.test(cleaned)) {
        expanded.push(cleaned);
      }
    }
  }

  return expanded;
}

function splitOutsideBackticksByAnd(input: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inBacktick = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "`") {
      inBacktick = !inBacktick;
      cur += ch;
      continue;
    }
    if (!inBacktick) {
      const slice = input.slice(i);
      const andMatch = /^\s+and\s+/i.exec(slice);
      if (andMatch && cur.trim().length > 0) {
        out.push(cur.trim());
        cur = "";
        i += andMatch[0].length - 1;
        continue;
      }
    }
    cur += ch;
  }

  if (cur.trim()) out.push(cur.trim());
  return out;
}

function cleanColumnRefToken(raw: string): string {
  let token = raw.trim();
  // Strip trailing sentence punctuation
  token = token.replace(/[.,;)\]]+$/, "").trim();
  // Strip surrounding quotes or backticks across segments (e.g. `ds.tbl.col` or `ds`.`tbl`.`col`)
  if (
    (token.startsWith("`") && token.endsWith("`")) ||
    (token.startsWith('"') && token.endsWith('"')) ||
    (token.startsWith("'") && token.endsWith("'"))
  ) {
    token = token.slice(1, -1);
  }
  token = token.replace(/`/g, "").replace(/[.,;)\]]+$/, "").trim();
  return token;
}

function splitColumnRefParts(fullColumnRef: string): {
  tableRef: string | null;
  columnPath: string;
  columnName: string;
  topLevelColumn: string;
} {
  const colonIdx = fullColumnRef.indexOf(":");
  if (colonIdx !== -1) {
    const proj = fullColumnRef.slice(0, colonIdx);
    const rest = fullColumnRef.slice(colonIdx + 1);
    const restParts = rest.split(".").filter(Boolean);
    if (restParts.length >= 3) {
      const tableRef = `${proj}:${restParts[0]}.${restParts[1]}`;
      const colParts = restParts.slice(2);
      return {
        tableRef,
        columnPath: colParts.join("."),
        columnName: colParts[colParts.length - 1],
        topLevelColumn: colParts[0],
      };
    }
    if (restParts.length >= 1) {
      const tableRef =
        restParts.length > 1
          ? `${proj}:${restParts.slice(0, -1).join(".")}`
          : null;
      const last = restParts[restParts.length - 1];
      return {
        tableRef,
        columnPath: last,
        columnName: last,
        topLevelColumn: last,
      };
    }
  }

  const parts = fullColumnRef.split(".").filter(Boolean);
  if (parts.length <= 1) {
    const single = parts[0] ?? fullColumnRef;
    return {
      tableRef: null,
      columnPath: single,
      columnName: single,
      topLevelColumn: single,
    };
  }

  if (parts.length === 2 || parts.length === 3) {
    const col = parts[parts.length - 1];
    return {
      tableRef: parts.slice(0, -1).join("."),
      columnPath: col,
      columnName: col,
      topLevelColumn: col,
    };
  }

  // parts.length >= 4: check if first segment looks like a GCP project ID (contains `-`)
  if (parts[0].includes("-")) {
    const tableRef = parts.slice(0, 3).join(".");
    const colParts = parts.slice(3);
    return {
      tableRef,
      columnPath: colParts.join("."),
      columnName: colParts[colParts.length - 1],
      topLevelColumn: colParts[0],
    };
  }

  const col = parts[parts.length - 1];
  return {
    tableRef: parts.slice(0, -1).join("."),
    columnPath: col,
    columnName: col,
    topLevelColumn: col,
  };
}

export function groupRestrictedColumnsByTag(
  issues: RestrictedColumnIssue[]
): PolicyTagGroup[] {
  const groups: PolicyTagGroup[] = [];
  const byTag = new Map<string, PolicyTagGroup>();

  for (const issue of issues) {
    let group = byTag.get(issue.policyTag);
    if (!group) {
      group = { policyTag: issue.policyTag, issues: [] };
      byTag.set(issue.policyTag, group);
      groups.push(group);
    }
    group.issues.push(issue);
  }

  return groups;
}

export function getUniqueRestrictedColumnNames(
  issues: RestrictedColumnIssue[]
): string[] {
  const seen = new Set<string>();
  const names: string[] = [];

  for (const issue of issues) {
    const key = issue.columnName.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(issue.columnName);
  }

  return names;
}

export function formatRestrictedColumnsList(
  issues: RestrictedColumnIssue[]
): string {
  return getUniqueRestrictedColumnNames(issues).join(", ");
}

export function formatRestrictedExceptClause(
  issues: RestrictedColumnIssue[]
): string {
  const seen = new Set<string>();
  const cols: string[] = [];

  for (const issue of issues) {
    const col = issue.topLevelColumn || issue.columnName;
    const key = col.toLowerCase();
    if (!col || seen.has(key)) continue;
    seen.add(key);
    cols.push(col);
  }

  if (cols.length === 0) return "";
  return `EXCEPT (${cols.join(", ")})`;
}

export function formatRestrictedColumnsSummary(
  issues: RestrictedColumnIssue[]
): string {
  if (issues.length === 0) return "";

  const uniqueCols = getUniqueRestrictedColumnNames(issues);
  const lines = [`Restricted columns (${uniqueCols.length}):`];

  for (const issue of issues) {
    const tablePart = issue.tableRef ? ` (${issue.tableRef})` : "";
    const colDisplay =
      issue.columnPath !== issue.columnName
        ? issue.columnPath
        : issue.columnName;
    lines.push(`- ${colDisplay}${tablePart} — Policy tag: ${issue.policyTag}`);
  }

  return lines.join("\n");
}

interface SqlToken {
  kind: "ident" | "backtick" | "star" | "dot" | "punct" | "keyword_or_word";
  raw: string;
  value: string;
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
}

const TABLE_CONTEXT_KEYWORDS = new Set([
  "FROM",
  "JOIN",
  "INTO",
  "UPDATE",
  "TABLE",
  "MERGE",
]);

const WILDCARD_PRECEDERS = new Set([
  "SELECT",
  "DISTINCT",
  "ALL",
  ",",
  ".",
]);

function tokenizeSqlForHighlight(sql: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  const len = sql.length;
  let line = 1;
  let col = 1;
  let i = 0;

  const advance = (count = 1) => {
    for (let k = 0; k < count && i < len; k++) {
      if (sql[i] === "\n") {
        line += 1;
        col = 1;
      } else {
        col += 1;
      }
      i += 1;
    }
  };

  while (i < len) {
    const ch = sql[i];

    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      advance();
      continue;
    }

    // Line comment `--` or `#`
    if ((ch === "-" && sql[i + 1] === "-") || ch === "#") {
      while (i < len && sql[i] !== "\n") {
        advance();
      }
      continue;
    }

    // Block comment `/* ... */`
    if (ch === "/" && sql[i + 1] === "*") {
      advance(2);
      while (i < len && !(sql[i] === "*" && sql[i + 1] === "/")) {
        advance();
      }
      if (i < len) advance(2);
      continue;
    }

    // String literals `'...'` or `"..."` (including triple-quoted)
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const isTriple = sql[i + 1] === quote && sql[i + 2] === quote;
      advance(isTriple ? 3 : 1);
      while (i < len) {
        if (sql[i] === "\\") {
          advance(2);
          continue;
        }
        if (isTriple) {
          if (
            sql[i] === quote &&
            sql[i + 1] === quote &&
            sql[i + 2] === quote
          ) {
            advance(3);
            break;
          }
        } else if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            advance(2);
            continue;
          }
          advance();
          break;
        }
        advance();
      }
      continue;
    }

    // Backtick identifier `` `...` ``
    if (ch === "`") {
      const startLine = line;
      const startCol = col;
      const startIdx = i;
      advance();
      while (i < len && sql[i] !== "`") {
        if (sql[i] === "\\") {
          advance(2);
          continue;
        }
        advance();
      }
      if (i < len && sql[i] === "`") advance();
      const raw = sql.slice(startIdx, i);
      const inner = raw.startsWith("`") && raw.endsWith("`") ? raw.slice(1, -1) : raw.slice(1);
      tokens.push({
        kind: "backtick",
        raw,
        value: inner,
        startLine,
        startCol,
        endLine: line,
        endCol: col,
      });
      continue;
    }

    // Identifier / keyword
    if (/[A-Za-z_]/.test(ch)) {
      const startLine = line;
      const startCol = col;
      const startIdx = i;
      advance();
      while (i < len && /[A-Za-z0-9_$]/.test(sql[i])) {
        advance();
      }
      const raw = sql.slice(startIdx, i);
      tokens.push({
        kind: "ident",
        raw,
        value: raw,
        startLine,
        startCol,
        endLine: line,
        endCol: col,
      });
      continue;
    }

    // Numbers (consume cleanly so dots in floats don't look like dot tokens)
    if (/[0-9]/.test(ch)) {
      const startLine = line;
      const startCol = col;
      const startIdx = i;
      advance();
      while (i < len && /[0-9_.]/.test(sql[i])) {
        advance();
      }
      const raw = sql.slice(startIdx, i);
      tokens.push({
        kind: "punct",
        raw,
        value: raw,
        startLine,
        startCol,
        endLine: line,
        endCol: col,
      });
      continue;
    }

    // Star / Dot / Punctuation
    const startLine = line;
    const startCol = col;
    advance();
    tokens.push({
      kind: ch === "*" ? "star" : ch === "." ? "dot" : "punct",
      raw: ch,
      value: ch,
      startLine,
      startCol,
      endLine: line,
      endCol: col,
    });
  }

  return tokens;
}

function isPartOfTableReference(tokens: SqlToken[], index: number): boolean {
  // Walk backwards across `a.b.c` dotted chains to see if a FROM/JOIN keyword precedes the chain
  let idx = index;
  while (idx >= 2 && tokens[idx - 1].kind === "dot") {
    const prevIdent = tokens[idx - 2];
    if (prevIdent.kind !== "ident" && prevIdent.kind !== "backtick") break;
    idx -= 2;
  }
  if (idx <= 0) return false;
  const before = tokens[idx - 1];
  return (
    before.kind === "ident" &&
    TABLE_CONTEXT_KEYWORDS.has(before.value.toUpperCase())
  );
}

function tokenMatchesIdentifier(token: SqlToken, targetLower: string): boolean {
  if (token.kind === "ident") {
    return token.value.toLowerCase() === targetLower;
  }
  if (token.kind === "backtick") {
    const val = token.value.toLowerCase();
    if (val === targetLower) return true;
    const segments = val.split(".");
    return segments[segments.length - 1] === targetLower;
  }
  return false;
}

export function findRestrictedColumnSpansInSql(
  sql: string,
  issues: RestrictedColumnIssue[]
): RestrictedColumnSpan[] {
  if (!sql || issues.length === 0) return [];

  const tokens = tokenizeSqlForHighlight(sql);
  const spans: RestrictedColumnSpan[] = [];
  const unmatchedIssues: RestrictedColumnIssue[] = [];

  const collectMatchesForTarget = (
    issue: RestrictedColumnIssue,
    targetName: string
  ): RestrictedColumnSpan[] => {
    const targetLower = targetName.toLowerCase();
    const found: RestrictedColumnSpan[] = [];

    for (let idx = 0; idx < tokens.length; idx++) {
      const tok = tokens[idx];
      if (!tokenMatchesIdentifier(tok, targetLower)) continue;

      const prev = idx > 0 ? tokens[idx - 1] : null;
      const next = idx + 1 < tokens.length ? tokens[idx + 1] : null;

      // Skip alias targets: `expr AS ssn`
      if (prev && prev.kind === "ident" && prev.value.toUpperCase() === "AS") {
        continue;
      }

      // Skip qualifiers: `ssn.sub` or `mydataset.customers.ssn` where token is followed by `.`
      if (next && next.kind === "dot") {
        continue;
      }

      // Skip table names in FROM/JOIN clauses (when token is part of a table path after FROM/JOIN)
      if (isPartOfTableReference(tokens, idx)) {
        continue;
      }

      found.push({
        issue,
        startLineNumber: tok.startLine,
        startColumn: tok.startCol,
        endLineNumber: tok.endLine,
        endColumn: tok.endCol,
        matchedViaWildcard: false,
      });
    }

    return found;
  };

  for (const issue of issues) {
    let issueMatches = collectMatchesForTarget(issue, issue.columnName);

    if (
      issueMatches.length === 0 &&
      issue.topLevelColumn &&
      issue.topLevelColumn.toLowerCase() !== issue.columnName.toLowerCase()
    ) {
      issueMatches = collectMatchesForTarget(issue, issue.topLevelColumn);
    }

    if (issueMatches.length > 0) {
      spans.push(...issueMatches);
    } else {
      unmatchedIssues.push(issue);
    }
  }

  if (unmatchedIssues.length > 0) {
    // Highlight SELECT * / SELECT t.* wildcards when column names weren't written explicitly
    const wildcardTokens = tokens.filter((tok, idx) => {
      if (tok.kind !== "star") return false;
      const prev = idx > 0 ? tokens[idx - 1] : null;
      if (!prev) return false;
      if (prev.kind === "punct" && prev.value === "(") return false;
      return WILDCARD_PRECEDERS.has(prev.value.toUpperCase());
    });

    for (const starTok of wildcardTokens) {
      for (const issue of unmatchedIssues) {
        spans.push({
          issue,
          startLineNumber: starTok.startLine,
          startColumn: starTok.startCol,
          endLineNumber: starTok.endLine,
          endColumn: starTok.endCol,
          matchedViaWildcard: true,
        });
      }
    }
  }

  return spans;
}
