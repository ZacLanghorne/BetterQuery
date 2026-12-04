import type { CopilotModelInfo } from "../types/ipc";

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

export interface CopilotSqlProposal {
  id: string;
  sql: string;
  target: "full" | "selection";
  originalSql: string;
  diff: SqlProposalDiff;
  status: "pending" | "accepted" | "declined";
}

export type MarkdownSegment =
  | { kind: "prose"; text: string }
  | { kind: "code"; language: string; code: string; editTarget: "full" | "selection" | null };

export interface BigQueryChatPromptInput {
  userPrompt: string;
  tabTitle: string;
  sql: string;
  includeScript: boolean;
  selection?: string | null;
  selectionLines?: [number, number] | null;
  activeError?: string | null;
  includeError?: boolean;
  schemaContextDdl?: string | null;
}

export function buildBigQueryChatPrompt(input: BigQueryChatPromptInput): string {
  const sections: string[] = [
    "You are GitHub Copilot inside BetterQuery, a Google BigQuery Standard SQL desktop IDE.",
    "Important privacy rule: You only have schema metadata and the user's query text (never table row data).",
    "When proposing a rewritten query or modification that should be applied directly to the editor, place the complete SQL inside a ```sql fenced block and start that block with either `-- betterquery-edit: full` (for full script replacement) or `-- betterquery-edit: selection` (when updating only the highlighted selection).",
    `Active Tab: ${input.tabTitle}`,
  ];

  if (input.schemaContextDdl?.trim()) {
    sections.push(
      `Referenced BigQuery Metadata (Schemas Only):\n\`\`\`sql\n${input.schemaContextDdl.trim()}\n\`\`\``
    );
  }

  if (input.includeScript && input.sql.trim()) {
    const trimmedSql =
      input.sql.length > 16_000
        ? `${input.sql.slice(0, 16_000)}\n-- [script truncated]`
        : input.sql;
    sections.push(`Current SQL Script:\n\`\`\`sql\n${trimmedSql}\n\`\`\``);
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
  /^\s*(?:--|<!--)\s*betterquery-edit:\s*(full|selection)\s*(?:-->)?\s*(?:\r?\n)?/i;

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
    let editTarget: "full" | "selection" | null = null;
    const markerMatch = EDIT_MARKER_REGEX.exec(code);
    if (markerMatch) {
      editTarget = markerMatch[1].toLowerCase() as "full" | "selection";
      code = code.slice(markerMatch[0].length).replace(/^\r?\n/, "");
    }

    segments.push({
      kind: "code",
      language: lang,
      code,
      editTarget,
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

export function extractSqlProposals(
  markdown: string,
  fullScriptSql: string,
  selectionSql: string | null | undefined,
  messageId: string
): CopilotSqlProposal[] {
  const segments = splitMarkdownSegments(markdown);
  const proposals: CopilotSqlProposal[] = [];
  let idx = 0;

  for (const seg of segments) {
    if (seg.kind !== "code") continue;
    const isSql =
      seg.language === "sql" ||
      seg.language === "bigquery" ||
      seg.language === "bqsql" ||
      seg.language === "";
    if (!isSql || !seg.code.trim()) continue;

    const target: "full" | "selection" =
      seg.editTarget === "selection" && selectionSql?.trim()
        ? "selection"
        : "full";
    const baseline =
      target === "selection" && selectionSql?.trim()
        ? selectionSql
        : fullScriptSql;

    // Skip if identical to baseline
    if (seg.code.trim() === baseline.trim()) {
      continue;
    }

    idx += 1;
    proposals.push({
      id: `${messageId}-prop-${idx}`,
      sql: seg.code,
      target,
      originalSql: baseline,
      diff: computeSimpleLineDiff(baseline, seg.code),
      status: "pending",
    });
  }

  return proposals;
}

export function computeSimpleLineDiff(
  originalText: string,
  proposedText: string
): SqlProposalDiff {
  const a = originalText ? originalText.split(/\r?\n/) : [];
  const b = proposedText ? proposedText.split(/\r?\n/) : [];

  // Fallback for very large scripts so DP stays instant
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

  return { addedLines, removedLines, lines };
}
