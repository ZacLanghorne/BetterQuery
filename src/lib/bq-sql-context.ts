export type ColumnOrderMode = "schema" | "alphabetical";

export interface TableTuple {
  projectId: string;
  datasetId: string;
  tableName: string;
}

export interface TableReference extends TableTuple {
  alias: string | null;
}

export type CompletionContext =
  | { kind: "dataset_for_project"; projectId: string; prefix: string }
  | {
      kind: "resource_for_dataset";
      projectId: string;
      datasetId: string;
      prefix: string;
    }
  | { kind: "table_search"; prefix: string }
  | { kind: "alias_columns"; alias: string; prefix: string }
  | { kind: "general"; prefix: string };

const TABLE_REF_RE =
  /\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+`?([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_]+)\.([a-zA-Z0-9_*]+)`?(?:\s+(?:AS\s+)?([a-zA-Z_][a-zA-Z0-9_]*))?/gi;

const TWO_PART_TABLE_REF_RE =
  /\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+(?:`([a-zA-Z0-9_]+)\.([a-zA-Z0-9_*]+)`|([a-zA-Z0-9_]+)\.([a-zA-Z0-9_*]+)(?!\.))(?:\s+(?:AS\s+)?([a-zA-Z_][a-zA-Z0-9_]*))?/gi;

const BACKTICKED_THREE_PART_RE =
  /`([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_]+)\.([a-zA-Z0-9_*]+)`(?!\s*\()/g;

const SQL_LITERAL_OR_COMMENT_RE =
  /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`[^`]*`|(--[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)/g;

const MAX_PREFETCH_TABLES = 15;

const RESERVED_POST_TABLE = new Set([
  "WHERE", "ON", "USING", "GROUP", "ORDER", "HAVING", "LIMIT", "QUALIFY",
  "UNION", "INTERSECT", "EXCEPT", "INNER", "LEFT", "RIGHT", "FULL", "CROSS",
  "JOIN", "SET", "VALUES", "WINDOW", "AS",
]);

function stripSqlComments(sql: string): string {
  return sql.replace(SQL_LITERAL_OR_COMMENT_RE, (full, comment: string | undefined) =>
    comment ? " " : full
  );
}

export function extractReferencedTables(
  sql: string,
  defaultProjectId?: string | null
): TableReference[] {
  const candidates: Array<{ index: number; ref: TableReference }> = [];
  const threePartStarts = new Set<number>();

  TABLE_REF_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TABLE_REF_RE.exec(sql)) !== null) {
    threePartStarts.add(match.index);
    const rawAlias = match[4];
    const alias =
      rawAlias && !RESERVED_POST_TABLE.has(rawAlias.toUpperCase())
        ? rawAlias
        : null;
    candidates.push({
      index: match.index,
      ref: {
        projectId: match[1],
        datasetId: match[2],
        tableName: match[3],
        alias,
      },
    });
  }

  const trimmedProject = defaultProjectId?.trim();
  if (trimmedProject) {
    TWO_PART_TABLE_REF_RE.lastIndex = 0;
    while ((match = TWO_PART_TABLE_REF_RE.exec(sql)) !== null) {
      if (threePartStarts.has(match.index)) continue;
      const datasetId = match[1] ?? match[3];
      const tableName = match[2] ?? match[4];
      if (!datasetId || !tableName || datasetId.includes("-")) continue;
      const rawAlias = match[5];
      const alias =
        rawAlias && !RESERVED_POST_TABLE.has(rawAlias.toUpperCase())
          ? rawAlias
          : null;
      candidates.push({
        index: match.index,
        ref: {
          projectId: trimmedProject,
          datasetId,
          tableName,
          alias,
        },
      });
    }
  }

  candidates.sort((a, b) => a.index - b.index);

  const out: TableReference[] = [];
  const seen = new Set<string>();
  for (const { ref } of candidates) {
    const key = `${ref.projectId}.${ref.datasetId}.${ref.tableName}:${ref.alias ?? ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(ref);
    }
  }
  return out;
}

export function extractPrefetchableTables(
  sql: string,
  defaultProjectId?: string | null
): TableTuple[] {
  const cleaned = stripSqlComments(sql);
  const out: TableTuple[] = [];
  const seen = new Set<string>();

  const pushUnique = (projectId: string, datasetId: string, tableName: string) => {
    if (!projectId || !datasetId || !tableName || tableName.includes("*")) {
      return;
    }
    const key = `${projectId}.${datasetId}.${tableName}`;
    if (!seen.has(key) && out.length < MAX_PREFETCH_TABLES) {
      seen.add(key);
      out.push({ projectId, datasetId, tableName });
    }
  };

  for (const ref of extractReferencedTables(cleaned, defaultProjectId)) {
    pushUnique(ref.projectId, ref.datasetId, ref.tableName);
  }

  BACKTICKED_THREE_PART_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = BACKTICKED_THREE_PART_RE.exec(cleaned)) !== null) {
    pushUnique(match[1], match[2], match[3]);
  }

  return out;
}

export function buildColumnSortText(
  order: ColumnOrderMode,
  tableIndex: number,
  ordinalPos: number | null | undefined,
  columnPath: string,
  fallbackIndex: number
): string {
  const tablePad = String(Math.max(0, tableIndex)).padStart(3, "0");
  const lowerPath = columnPath.toLowerCase();
  if (order === "alphabetical") {
    return `0_${lowerPath}_${tablePad}`;
  }
  const pos =
    typeof ordinalPos === "number" && Number.isFinite(ordinalPos) && ordinalPos >= 0
      ? Math.floor(ordinalPos)
      : Math.max(0, Math.floor(fallbackIndex));
  return `0_${tablePad}_${String(pos).padStart(5, "0")}_${lowerPath}`;
}

export function detectCompletionContext(linePrefix: string): CompletionContext {
  const dsTableMatch =
    /(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+`?([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_]+)\.([a-zA-Z0-9_*]*)$/i.exec(
      linePrefix
    );
  if (dsTableMatch) {
    return {
      kind: "resource_for_dataset",
      projectId: dsTableMatch[1],
      datasetId: dsTableMatch[2],
      prefix: dsTableMatch[3],
    };
  }

  const projMatch =
    /(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+`?([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_]*)$/i.exec(
      linePrefix
    );
  if (projMatch) {
    return {
      kind: "dataset_for_project",
      projectId: projMatch[1],
      prefix: projMatch[2],
    };
  }

  const tableStartMatch =
    /(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+`?([a-zA-Z0-9_-]*)$/i.exec(linePrefix);
  if (tableStartMatch) {
    return {
      kind: "table_search",
      prefix: tableStartMatch[1],
    };
  }

  const aliasMatch = /\b([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z0-9_]*)$/.exec(
    linePrefix
  );
  if (aliasMatch) {
    return {
      kind: "alias_columns",
      alias: aliasMatch[1],
      prefix: aliasMatch[2],
    };
  }

  const wordMatch = /([a-zA-Z0-9_]*)$/.exec(linePrefix);
  return {
    kind: "general",
    prefix: wordMatch ? wordMatch[1] : "",
  };
}
