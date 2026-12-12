import type { CopilotModelInfo } from "../types/ipc";
import {
  splitBigQueryStatements,
  type SqlStatement,
} from "./bq-statement-splitter";

export interface ChatModelPickerState {
  autoLabel: string;
  defaultModelId: string | null;
  explicitModels: CopilotModelInfo[];
}

function isAutoModelEntry(m: CopilotModelInfo): boolean {
  return (
    m.id.trim().toLowerCase() === "auto" ||
    m.name.trim().toLowerCase() === "auto"
  );
}

export function buildChatModelPickerState(
  models: CopilotModelInfo[]
): ChatModelPickerState {
  const chatScoped = models.filter(
    (m) => m.scopes.length === 0 || m.scopes.some((s) => s.includes("chat"))
  );
  const nonCompletionOnly = models.filter(
    (m) =>
      m.scopes.length === 0 || !m.scopes.every((s) => s === "completion")
  );
  const pool =
    chatScoped.length > 0
      ? chatScoped
      : nonCompletionOnly.length > 0
        ? nonCompletionOnly
        : models;

  const deduped: CopilotModelInfo[] = [];
  const seen = new Set<string>();
  for (const m of pool) {
    const key = m.id.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    deduped.push(m);
  }

  const defaultCandidate =
    deduped.find((m) => m.isChatDefault) ??
    deduped.find((m) => m.isChatFallback) ??
    deduped.find((m) => m.scopes.includes("chat-panel")) ??
    deduped[0];

  const explicitModels = deduped.filter((m) => !isAutoModelEntry(m));

  const resolvedNonAutoDefault =
    explicitModels.find((m) => m.isChatDefault) ??
    explicitModels.find((m) => m.isChatFallback) ??
    null;

  const autoLabel = resolvedNonAutoDefault
    ? `Auto (${resolvedNonAutoDefault.name})`
    : "Auto";

  return {
    autoLabel,
    defaultModelId: defaultCandidate?.id ?? null,
    explicitModels,
  };
}

export interface DiffLine {
  kind: "context" | "add" | "remove";
  text: string;
}

export interface SqlProposalDiff {
  addedLines: number;
  removedLines: number;
  lines: DiffLine[];
}

export type CopilotEditTarget = "full" | "selection" | "statement";

export interface CopilotProposalReplaceSpan {
  startOffset: number;
  endOffset: number;
  expectedText: string;
}

export interface CopilotSqlProposal {
  id: string;
  segmentIndex: number;
  sql: string;
  applySql: string;
  target: CopilotEditTarget;
  originalSql: string;
  targetLineRange?: [number, number] | null;
  replaceSpan?: CopilotProposalReplaceSpan | null;
  destructiveWarning?: string | null;
  diff: SqlProposalDiff;
  status: "pending" | "accepted" | "declined";
}

export type MarkdownSegment =
  | { kind: "prose"; text: string }
  | {
      kind: "code";
      language: string;
      code: string;
      editTarget: CopilotEditTarget | null;
      editLineRange?: [number, number] | null;
    };

export interface BigQueryChatPromptInput {
  userPrompt: string;
  tabTitle: string;
  sql: string;
  includeScript: boolean;
  selection?: string | null;
  selectionLines?: [number, number] | null;
  activeStatement?: SqlStatement | null;
  statementCount?: number;
  activeError?: string | null;
  includeError?: boolean;
  schemaContextDdl?: string | null;
}

export function buildBigQueryChatPrompt(input: BigQueryChatPromptInput): string {
  const sections: string[] = [
    "You are GitHub Copilot inside BetterQuery, a Google BigQuery Standard SQL desktop IDE.",
    "Important privacy rule: You only have schema metadata and the user's query text (never table row data).",
    [
      "When proposing a SQL change to apply directly to the editor, place the SQL inside a ```sql fenced block starting with one of these directives:",
      "- `-- betterquery-edit: selection` when replacing only the highlighted selection.",
      "- `-- betterquery-edit: statement` when editing a single query/statement inside a multi-statement script (returns ONLY that single statement without omitting/deleting other queries).",
      "- `-- betterquery-edit: lines <start>-<end>` when replacing an explicit 1-based line range.",
      "- `-- betterquery-edit: full` ONLY when returning the complete, untruncated script (never omit unchanged queries under `full`).",
      "When explaining SQL, answering questions, or showing illustrative examples that are NOT meant as an edit to apply, output a normal ```sql fenced block WITHOUT any `-- betterquery-edit:` directive.",
    ].join("\n"),
    `Active Tab: ${input.tabTitle}`,
  ];

  if (input.schemaContextDdl?.trim()) {
    sections.push(
      `Referenced BigQuery Metadata (Schemas Only):\n\`\`\`sql\n${input.schemaContextDdl.trim()}\n\`\`\``
    );
  }

  if (input.includeScript && input.sql.trim()) {
    const trimmedSql =
      input.sql.length > 24_000
        ? `${input.sql.slice(0, 24_000)}\n-- [script truncated]`
        : input.sql;
    sections.push(`Current SQL Script:\n\`\`\`sql\n${trimmedSql}\n\`\`\``);
  }

  if (
    input.includeScript &&
    input.activeStatement &&
    (input.statementCount ?? 1) > 1
  ) {
    sections.push(
      `Active Statement Under Cursor (lines ${input.activeStatement.startLine}-${input.activeStatement.endLine}):\n\`\`\`sql\n${input.activeStatement.sql}\n\`\`\``
    );
  }

  if (input.selection?.trim()) {
    const lineLabel = input.selectionLines
      ? ` (lines ${input.selectionLines[0]}-${input.selectionLines[1]})`
      : "";
    sections.push(
      `Highlighted Selection${lineLabel}:\n\`\`\`sql\n${input.selection.trim()}\n\`\`\``
    );
  }

  if (input.includeError && input.activeError?.trim()) {
    sections.push(`Current BigQuery Error:\n\`\`\`text\n${input.activeError.trim()}\n\`\`\``);
  }

  sections.push(`User Request:\n${input.userPrompt.trim()}`);
  return sections.join("\n\n");
}

const FENCE_REGEX = /```([A-Za-z0-9_-]*)\r?\n([\s\S]*?)```/g;
const EDIT_MARKER_REGEX =
  /^\s*(?:--|<!--)\s*betterquery-edit:\s*(?:(full|selection|statement)|lines\s+(\d+)\s*[-–]\s*(\d+))\s*(?:-->)?\s*(?:\r?\n)?/i;

export function splitMarkdownSegments(markdown: string): MarkdownSegment[] {
  if (!markdown) return [];

  const segments: MarkdownSegment[] = [];
  let lastIndex = 0;
  FENCE_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = FENCE_REGEX.exec(markdown)) !== null) {
    if (match.index > lastIndex) {
      const prose = markdown.slice(lastIndex, match.index).trim();
      if (prose) {
        segments.push({ kind: "prose", text: prose });
      }
    }

    const lang = (match[1] || "text").toLowerCase();
    let code = match[2].replace(/\r?\n$/, "");
    let editTarget: CopilotEditTarget | null = null;
    let editLineRange: [number, number] | null = null;
    const markerMatch = EDIT_MARKER_REGEX.exec(code);
    if (markerMatch) {
      if (markerMatch[1]) {
        editTarget = markerMatch[1].toLowerCase() as CopilotEditTarget;
      } else if (markerMatch[2] && markerMatch[3]) {
        const startLine = Number.parseInt(markerMatch[2], 10);
        const endLine = Number.parseInt(markerMatch[3], 10);
        if (
          Number.isFinite(startLine) &&
          Number.isFinite(endLine) &&
          startLine >= 1 &&
          endLine >= startLine
        ) {
          editTarget = "statement";
          editLineRange = [startLine, endLine];
        }
      }
      code = code.slice(markerMatch[0].length).replace(/^\r?\n/, "");
    }

    segments.push({
      kind: "code",
      language: lang,
      code,
      editTarget,
      editLineRange,
    });

    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < markdown.length) {
    const tail = markdown.slice(lastIndex).trim();
    if (tail) {
      segments.push({ kind: "prose", text: tail });
    }
  }

  return segments;
}

const COMMON_SQL_KEYWORDS = new Set([
  "SELECT",
  "FROM",
  "WHERE",
  "GROUP",
  "ORDER",
  "HAVING",
  "QUALIFY",
  "LIMIT",
  "OFFSET",
  "JOIN",
  "LEFT",
  "RIGHT",
  "INNER",
  "OUTER",
  "CROSS",
  "FULL",
  "WITH",
  "UNION",
  "ALL",
  "DISTINCT",
  "CASE",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
  "AND",
  "NOT",
  "NULL",
  "TRUE",
  "FALSE",
  "CREATE",
  "REPLACE",
  "TABLE",
  "VIEW",
  "TEMP",
  "INSERT",
  "INTO",
  "UPDATE",
  "DELETE",
  "MERGE",
  "USING",
  "VALUES",
  "BEGIN",
  "DECLARE",
  "SET",
]);

function tokenizeMeaningfulSql(sql: string): {
  identifiers: Set<string>;
  tableRefs: Set<string>;
} {
  const identifiers = new Set<string>();
  const tableRefs = new Set<string>();

  const backtickRegex = /`([^`]+)`/g;
  let bMatch: RegExpExecArray | null;
  while ((bMatch = backtickRegex.exec(sql)) !== null) {
    const ref = bMatch[1].trim().toLowerCase();
    if (ref) tableRefs.add(ref);
  }

  const wordRegex = /[A-Za-z_][A-Za-z0-9_]{2,}/g;
  let wMatch: RegExpExecArray | null;
  while ((wMatch = wordRegex.exec(sql)) !== null) {
    const upper = wMatch[0].toUpperCase();
    if (!COMMON_SQL_KEYWORDS.has(upper)) {
      identifiers.add(wMatch[0].toLowerCase());
    }
  }

  return { identifiers, tableRefs };
}

function preserveStatementSemicolon(
  originalStmtSql: string,
  replacementSql: string
): string {
  const origHasSemi = originalStmtSql.trimEnd().endsWith(";");
  const trimmedRep = replacementSql.trimEnd();
  if (origHasSemi && !trimmedRep.endsWith(";")) {
    return `${trimmedRep};`;
  }
  return replacementSql;
}

function findBestMatchingStatement(
  statements: SqlStatement[],
  proposedSql: string,
  activeStatement?: SqlStatement | null,
  preferActiveFallback = false
): SqlStatement | null {
  if (statements.length === 0) return null;

  const propTokens = tokenizeMeaningfulSql(proposedSql);
  let bestStmt: SqlStatement | null = null;
  let bestScore = 0;

  for (const stmt of statements) {
    const stmtTokens = tokenizeMeaningfulSql(stmt.sql);
    let score = 0;

    if (propTokens.tableRefs.size > 0 && stmtTokens.tableRefs.size > 0) {
      let refOverlap = 0;
      for (const ref of propTokens.tableRefs) {
        if (stmtTokens.tableRefs.has(ref)) refOverlap += 1;
      }
      score +=
        (refOverlap /
          Math.max(propTokens.tableRefs.size, stmtTokens.tableRefs.size)) *
        0.55;
    }

    if (propTokens.identifiers.size > 0 && stmtTokens.identifiers.size > 0) {
      let idOverlap = 0;
      for (const id of propTokens.identifiers) {
        if (stmtTokens.identifiers.has(id)) idOverlap += 1;
      }
      score +=
        (idOverlap /
          Math.max(propTokens.identifiers.size, stmtTokens.identifiers.size)) *
        0.45;
    }

    if (
      activeStatement &&
      stmt.startOffset === activeStatement.startOffset &&
      stmt.endOffset === activeStatement.endOffset
    ) {
      score += 0.15;
    }

    if (score > bestScore) {
      bestScore = score;
      bestStmt = stmt;
    }
  }

  if (bestStmt && bestScore > 0.15) {
    return bestStmt;
  }

  if (preferActiveFallback && activeStatement) {
    return (
      statements.find(
        (s) =>
          s.startOffset === activeStatement.startOffset &&
          s.endOffset === activeStatement.endOffset
      ) ?? activeStatement
    );
  }

  return null;
}

function spliceLinesRange(
  fullScriptSql: string,
  startLine: number,
  endLine: number,
  replacementSql: string
): {
  splicedSql: string;
  startOffset: number;
  endOffset: number;
  expectedText: string;
  startLine: number;
  endLine: number;
} | null {
  const lineOffsets: { start: number; end: number; contentEnd: number }[] = [];
  let idx = 0;
  while (idx <= fullScriptSql.length) {
    const nl = fullScriptSql.indexOf("\n", idx);
    if (nl === -1) {
      const contentEnd =
        fullScriptSql.endsWith("\r") && fullScriptSql.length > idx
          ? fullScriptSql.length - 1
          : fullScriptSql.length;
      lineOffsets.push({
        start: idx,
        end: fullScriptSql.length,
        contentEnd,
      });
      break;
    }
    const contentEnd = nl > idx && fullScriptSql[nl - 1] === "\r" ? nl - 1 : nl;
    lineOffsets.push({ start: idx, end: nl + 1, contentEnd });
    idx = nl + 1;
    if (idx === fullScriptSql.length) {
      lineOffsets.push({ start: idx, end: idx, contentEnd: idx });
      break;
    }
  }

  if (startLine < 1 || endLine < startLine || endLine > lineOffsets.length) {
    return null;
  }

  const startOffset = lineOffsets[startLine - 1].start;
  const endOffset = lineOffsets[endLine - 1].contentEnd;
  const expectedText = fullScriptSql.slice(startOffset, endOffset);
  const eol = fullScriptSql.includes("\r\n") ? "\r\n" : "\n";
  const normalizedReplacement =
    eol === "\r\n"
      ? replacementSql.replace(/\r?\n/g, "\r\n")
      : replacementSql.replace(/\r\n/g, "\n");
  const splicedSql =
    fullScriptSql.slice(0, startOffset) +
    normalizedReplacement +
    fullScriptSql.slice(endOffset);

  return {
    splicedSql,
    startOffset,
    endOffset,
    expectedText,
    startLine,
    endLine,
  };
}

function computeDestructiveWarning(
  originalSql: string,
  diff: SqlProposalDiff
): string | null {
  const originalLines = originalSql ? originalSql.split(/\r?\n/).length : 0;
  if (originalLines >= 20 && diff.removedLines > originalLines * 0.5) {
    return `Large deletion: replaces the full script and removes ${diff.removedLines} of ${originalLines} lines. Inspect Diff before accepting.`;
  }
  return null;
}

export function extractSqlProposals(
  markdown: string,
  fullScriptSql: string,
  selectionSql: string | null | undefined,
  messageId: string,
  activeStatement?: SqlStatement | null
): CopilotSqlProposal[] {
  const segments = splitMarkdownSegments(markdown);
  const statements = splitBigQueryStatements(fullScriptSql);
  const proposals: CopilotSqlProposal[] = [];
  let idx = 0;

  for (let segIdx = 0; segIdx < segments.length; segIdx++) {
    const seg = segments[segIdx];
    if (seg.kind !== "code") continue;
    const isSql =
      seg.language === "sql" ||
      seg.language === "bigquery" ||
      seg.language === "bqsql" ||
      seg.language === "";
    if (!isSql || !seg.code.trim()) continue;
    // Only treat a SQL block as an editor Diff proposal when Copilot explicitly tagged it with `-- betterquery-edit: ...`.
    if (seg.editTarget === null) continue;

    let target: CopilotEditTarget = "full";
    let originalSql = fullScriptSql;
    let applySql = seg.code;
    let targetLineRange: [number, number] | null = null;
    let replaceSpan: CopilotProposalReplaceSpan | null = null;
    let destructiveWarning: string | null = null;

    if (seg.editTarget === "selection" && selectionSql?.trim()) {
      target = "selection";
      originalSql = selectionSql;
      applySql = seg.code;
    } else if (seg.editLineRange) {
      const spliced = spliceLinesRange(
        fullScriptSql,
        seg.editLineRange[0],
        seg.editLineRange[1],
        seg.code
      );
      if (spliced) {
        target = "statement";
        originalSql = fullScriptSql;
        applySql = spliced.splicedSql;
        targetLineRange = [spliced.startLine, spliced.endLine];
        replaceSpan = {
          startOffset: spliced.startOffset,
          endOffset: spliced.endOffset,
          expectedText: spliced.expectedText,
        };
      }
    } else if (
      statements.length >= 2 &&
      (seg.editTarget === "statement" ||
        (seg.editTarget !== "full" &&
          splitBigQueryStatements(seg.code).length === 1))
    ) {
      const matched = findBestMatchingStatement(
        statements,
        seg.code,
        activeStatement,
        seg.editTarget === "statement"
      );
      if (matched) {
        const replacement = preserveStatementSemicolon(matched.sql, seg.code);
        target = "statement";
        originalSql = fullScriptSql;
        applySql =
          fullScriptSql.slice(0, matched.startOffset) +
          replacement +
          fullScriptSql.slice(matched.endOffset);
        targetLineRange = [matched.startLine, matched.endLine];
        replaceSpan = {
          startOffset: matched.startOffset,
          endOffset: matched.endOffset,
          expectedText: matched.sql,
        };
      }
    }

    // Skip if identical to baseline
    if (applySql.trim() === originalSql.trim()) {
      continue;
    }

    const diff = computeSimpleLineDiff(originalSql, applySql);
    if (target === "full") {
      destructiveWarning = computeDestructiveWarning(originalSql, diff);
    }

    idx += 1;
    proposals.push({
      id: `${messageId}-prop-${idx}`,
      segmentIndex: segIdx,
      sql: seg.code,
      applySql,
      target,
      originalSql,
      targetLineRange,
      replaceSpan,
      destructiveWarning,
      diff,
      status: "pending",
    });
  }

  return proposals;
}

export function computeSimpleLineDiff(
  originalText: string,
  proposedText: string
): SqlProposalDiff {
  const rawA = originalText ? originalText.split(/\r?\n/) : [];
  const rawB = proposedText ? proposedText.split(/\r?\n/) : [];

  let prefixLen = 0;
  while (
    prefixLen < rawA.length &&
    prefixLen < rawB.length &&
    rawA[prefixLen] === rawB[prefixLen]
  ) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < rawA.length - prefixLen &&
    suffixLen < rawB.length - prefixLen &&
    rawA[rawA.length - 1 - suffixLen] === rawB[rawB.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const a = rawA.slice(prefixLen, rawA.length - suffixLen);
  const b = rawB.slice(prefixLen, rawB.length - suffixLen);

  // Fallback only if the *changed* region itself is huge
  if (a.length * b.length > 40_000) {
    const lines: DiffLine[] = [
      ...a.slice(0, 20).map((t) => ({ kind: "remove" as const, text: t })),
      ...b.slice(0, 20).map((t) => ({ kind: "add" as const, text: t })),
    ];
    return {
      addedLines: b.length,
      removedLines: a.length,
      lines,
    };
  }

  const m = a.length;
  const n = b.length;
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const lines: DiffLine[] = [];
  for (let k = 0; k < prefixLen; k++) {
    lines.push({ kind: "context", text: rawA[k] });
  }

  let addedLines = 0;
  let removedLines = 0;
  let i = 0;
  let j = 0;

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push({ kind: "context", text: a[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ kind: "remove", text: a[i] });
      removedLines += 1;
      i += 1;
    } else {
      lines.push({ kind: "add", text: b[j] });
      addedLines += 1;
      j += 1;
    }
  }

  while (i < m) {
    lines.push({ kind: "remove", text: a[i] });
    removedLines += 1;
    i += 1;
  }
  while (j < n) {
    lines.push({ kind: "add", text: b[j] });
    addedLines += 1;
    j += 1;
  }

  for (let k = rawA.length - suffixLen; k < rawA.length; k++) {
    lines.push({ kind: "context", text: rawA[k] });
  }

  return { addedLines, removedLines, lines };
}
