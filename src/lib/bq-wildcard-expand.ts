import {
  collectStatementTableTuples,
  parseCtesAndScope,
  resolveCteColumnsMap,
  resolveSourceColumns,
  type QuerySourceRef,
  type SqlScopeAnalysis,
  type WildcardProjection,
} from "./bq-cte-parser";
import type { TableTuple } from "./bq-sql-context";
import type { CachedColumnInfo, FormatterCommaStyle } from "../types/ipc";

export interface ExpandableWildcardTarget {
  wildcard: WildcardProjection;
  label: string;
  scope: SqlScopeAnalysis;
  requiredTables: TableTuple[];
}

export interface WildcardExpansionOptions {
  defaultProjectId?: string | null;
  indentSize?: number;
  commaStyle?: FormatterCommaStyle;
}

export interface WildcardExpansionEdit {
  startOffset: number;
  endOffset: number;
  replacementText: string;
  columnCount: number;
}

const BQ_RESERVED_IDENT_KEYWORDS = new Set([
  "ALL",
  "AND",
  "ANY",
  "ARRAY",
  "AS",
  "ASC",
  "ASSERT_ROWS_MODIFIED",
  "AT",
  "BETWEEN",
  "BY",
  "CASE",
  "CAST",
  "COLLATE",
  "CONTAINS",
  "CREATE",
  "CROSS",
  "CUBE",
  "CURRENT",
  "DEFAULT",
  "DEFINE",
  "DESC",
  "DISTINCT",
  "ELSE",
  "END",
  "ENUM",
  "ESCAPE",
  "EXCEPT",
  "EXCLUDE",
  "EXISTS",
  "EXTRACT",
  "FALSE",
  "FETCH",
  "FOLLOWING",
  "FOR",
  "FROM",
  "FULL",
  "GROUP",
  "GROUPING",
  "GROUPS",
  "HASH",
  "HAVING",
  "IF",
  "IGNORE",
  "IN",
  "INNER",
  "INTERSECT",
  "INTERVAL",
  "INTO",
  "IS",
  "JOIN",
  "LATERAL",
  "LEFT",
  "LIKE",
  "LIMIT",
  "LOOKUP",
  "MERGE",
  "NATURAL",
  "NEW",
  "NO",
  "NOT",
  "NULL",
  "NULLS",
  "OF",
  "ON",
  "OR",
  "ORDER",
  "OUTER",
  "OVER",
  "PARTITION",
  "PRECEDING",
  "PROTO",
  "QUALIFY",
  "RANGE",
  "RECURSIVE",
  "RESPECT",
  "RIGHT",
  "ROLLUP",
  "ROWS",
  "SELECT",
  "SET",
  "SOME",
  "STRUCT",
  "TABLESAMPLE",
  "THEN",
  "TO",
  "TREAT",
  "TRUE",
  "UNBOUNDED",
  "UNION",
  "UNNEST",
  "USING",
  "WHEN",
  "WHERE",
  "WINDOW",
  "WITH",
  "WITHIN",
]);

export function formatBigQueryColumnIdent(name: string): string {
  if (
    /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) &&
    !BQ_RESERVED_IDENT_KEYWORDS.has(name.toUpperCase())
  ) {
    return name;
  }
  return `\`${name.replace(/`/g, "\\`")}\``;
}

function collectRequiredTablesForScope(
  scope: SqlScopeAnalysis,
  defaultProjectId?: string | null
): TableTuple[] {
  const out = collectStatementTableTuples(scope.statementSql, defaultProjectId);
  const seen = new Set(
    out.map((t) => `${t.projectId}.${t.datasetId}.${t.tableName}`)
  );

  for (const src of scope.activeSources) {
    if (src.kind === "table" && !src.tableName.includes("*")) {
      const key = `${src.projectId}.${src.datasetId}.${src.tableName}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({
          projectId: src.projectId,
          datasetId: src.datasetId,
          tableName: src.tableName,
        });
      }
    }
  }

  return out;
}

export function findExpandableWildcardAtOffset(
  fullSql: string,
  cursorOffset: number,
  defaultProjectId?: string | null,
  selection?: { startOffset: number; endOffset: number } | null
): ExpandableWildcardTarget | null {
  if (!fullSql.trim()) return null;

  const scope = parseCtesAndScope(fullSql, cursorOffset, defaultProjectId);
  if (scope.activeWildcards.length === 0) return null;

  let matched: WildcardProjection | null = null;

  // 1. Prefer wildcard overlapping a non-empty user selection
  if (selection && selection.endOffset > selection.startOffset) {
    matched =
      scope.activeWildcards.find(
        (w) =>
          w.startOffset <= selection.endOffset &&
          w.endOffset >= selection.startOffset
      ) ?? null;
  }

  // 2. Cursor directly on `*`, `t.*`, or inside its `EXCEPT`/`REPLACE` clause
  if (!matched) {
    matched =
      scope.activeWildcards.find(
        (w) =>
          cursorOffset >= w.startOffset - 1 && cursorOffset <= w.endOffset + 1
      ) ?? null;
  }

  // 3. Cursor anywhere inside the active SELECT projection list (e.g. right-clicking `SELECT`)
  if (!matched && scope.activeSelectRange) {
    const { startOffset, endOffset } = scope.activeSelectRange;
    if (cursorOffset >= startOffset && cursorOffset <= endOffset) {
      let bestDist = Number.MAX_SAFE_INTEGER;
      for (const w of scope.activeWildcards) {
        const dist =
          cursorOffset < w.startOffset
            ? w.startOffset - cursorOffset
            : cursorOffset > w.endOffset
              ? cursorOffset - w.endOffset
              : 0;
        if (dist < bestDist) {
          bestDist = dist;
          matched = w;
        }
      }
    }
  }

  if (!matched) return null;

  const label = matched.qualifier
    ? `Expand ${matched.qualifier}.* to Columns`
    : "Expand * to Columns";

  return {
    wildcard: matched,
    label,
    scope,
    requiredTables: collectRequiredTablesForScope(scope, defaultProjectId),
  };
}

function matchesSourceForWildcard(
  source: QuerySourceRef,
  qualifier: string
): boolean {
  const target = qualifier.toLowerCase();
  if (source.alias && source.alias.toLowerCase() === target) return true;
  if (source.kind === "cte") return source.cteName.toLowerCase() === target;
  if (source.kind === "table") return source.tableName.toLowerCase() === target;
  return false;
}

function resolveEmitQualifier(
  source: QuerySourceRef,
  explicitQualifier: string | null,
  multiSource: boolean
): string | null {
  if (explicitQualifier) return explicitQualifier;
  if (!multiSource) return null;
  if (source.alias) return source.alias;
  if (source.kind === "cte") return source.cteName;
  return null;
}

function joinMultilineItems(
  items: string[],
  indent: string,
  commaStyle: FormatterCommaStyle
): string {
  if (commaStyle === "leading") {
    return items.join(`\n${indent}, `);
  }
  return items.join(`,\n${indent}`);
}

export function buildWildcardExpansionEdit(
  fullSql: string,
  target: ExpandableWildcardTarget,
  tableColumnsByKey: Record<string, CachedColumnInfo[]>,
  options: WildcardExpansionOptions = {}
): WildcardExpansionEdit | null {
  const { scope, wildcard } = target;
  const cteColumnsMap = resolveCteColumnsMap(
    scope.allCtes,
    tableColumnsByKey,
    options.defaultProjectId
  );

  const matchedSources = wildcard.qualifier
    ? scope.activeSources.filter((s) =>
        matchesSourceForWildcard(s, wildcard.qualifier!)
      )
    : scope.activeSources;

  if (matchedSources.length === 0) return null;

  const exceptSet = new Set(wildcard.exceptColumns.map((c) => c.toLowerCase()));
  const replaceMap = new Map(
    wildcard.replaceItems.map((r) => [r.columnName.toLowerCase(), r])
  );
  const multiSource = matchedSources.length > 1;

  const emittedItems: string[] = [];

  for (const src of matchedSources) {
    const rawCols = resolveSourceColumns(
      src,
      cteColumnsMap,
      tableColumnsByKey,
      options.defaultProjectId
    );
    const topLevelCols = rawCols.filter((c) => !c.isNested);
    const qualifier = resolveEmitQualifier(src, wildcard.qualifier, multiSource);

    for (const col of topLevelCols) {
      const lowerName = col.name.toLowerCase();
      if (exceptSet.has(lowerName)) continue;

      const replaceItem = replaceMap.get(lowerName);
      if (replaceItem) {
        emittedItems.push(
          `${replaceItem.exprSql} AS ${formatBigQueryColumnIdent(replaceItem.columnName)}`
        );
        continue;
      }

      const formattedCol = formatBigQueryColumnIdent(col.name);
      emittedItems.push(
        qualifier
          ? `${formatBigQueryColumnIdent(qualifier)}.${formattedCol}`
          : formattedCol
      );
    }
  }

  if (emittedItems.length === 0) return null;

  const indentSize = Math.max(1, options.indentSize ?? 2);
  const commaStyle: FormatterCommaStyle =
    options.commaStyle === "leading" ? "leading" : "trailing";
  const indentUnit = " ".repeat(indentSize);

  const lineStart = fullSql.lastIndexOf("\n", wildcard.startOffset - 1) + 1;
  const rawLineEnd = fullSql.indexOf("\n", wildcard.endOffset);
  const lineEnd = rawLineEnd === -1 ? fullSql.length : rawLineEnd;

  const lineTextBefore = fullSql.slice(lineStart, wildcard.startOffset);
  const lineTextAfter = fullSql.slice(wildcard.endOffset, lineEnd);
  const indentMatch = /^[ \t]*/.exec(fullSql.slice(lineStart, lineEnd));
  const lineIndent = indentMatch ? indentMatch[0] : "";

  let replaceStart = wildcard.startOffset;
  let replaceEnd = wildcard.endOffset;
  let replacementText: string;

  if (/^[ \t]*$/.test(lineTextBefore)) {
    // Case A: Wildcard is on its own indented line
    replacementText = joinMultilineItems(emittedItems, lineIndent, commaStyle);
  } else if (
    /\b(?:SELECT(?:\s+(?:ALL|DISTINCT))?(?:\s+AS\s+(?:STRUCT|VALUE))?)[ \t]+$/i.test(
      lineTextBefore
    ) &&
    (/^[ \t]*$/.test(lineTextAfter) || /^[ \t]+FROM\b/i.test(lineTextAfter))
  ) {
    // Case B: Inline `SELECT *` as sole item before EOL or `FROM`
    const leadingSpaces = /[ \t]+$/.exec(lineTextBefore);
    if (leadingSpaces) {
      replaceStart -= leadingSpaces[0].length;
    }
    const colIndent = lineIndent + indentUnit;
    const body = `\n${colIndent}${joinMultilineItems(emittedItems, colIndent, commaStyle)}`;

    const fromMatch = /^([ \t]+)FROM\b/i.exec(lineTextAfter);
    if (fromMatch) {
      replaceEnd += fromMatch[1].length;
      replacementText = `${body}\n${lineIndent}`;
    } else {
      replacementText = body;
    }
  } else if (emittedItems.length <= 4) {
    // Case C (short): Inline alongside sibling projection items
    replacementText = emittedItems.join(", ");
  } else {
    // Case C (long): Multi-line indented alongside sibling projection items
    const colIndent = lineIndent + indentUnit;
    replacementText = joinMultilineItems(emittedItems, colIndent, commaStyle);
  }

  return {
    startOffset: replaceStart,
    endOffset: replaceEnd,
    replacementText,
    columnCount: emittedItems.length,
  };
}
