export interface TableReference {
  projectId: string;
  datasetId: string;
  tableName: string;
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

const RESERVED_POST_TABLE = new Set([
  "WHERE", "ON", "USING", "GROUP", "ORDER", "HAVING", "LIMIT", "QUALIFY",
  "UNION", "INTERSECT", "EXCEPT", "INNER", "LEFT", "RIGHT", "FULL", "CROSS",
  "JOIN", "SET", "VALUES", "WINDOW", "AS",
]);

export function extractReferencedTables(sql: string): TableReference[] {
  const out: TableReference[] = [];
  const seen = new Set<string>();
  TABLE_REF_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TABLE_REF_RE.exec(sql)) !== null) {
    const projectId = match[1];
    const datasetId = match[2];
    const tableName = match[3];
    const rawAlias = match[4];
    const alias =
      rawAlias && !RESERVED_POST_TABLE.has(rawAlias.toUpperCase())
        ? rawAlias
        : null;

    const key = `${projectId}.${datasetId}.${tableName}:${alias ?? ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ projectId, datasetId, tableName, alias });
    }
  }
  return out;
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
