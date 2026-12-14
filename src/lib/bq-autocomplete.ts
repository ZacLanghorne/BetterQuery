import * as monaco from "./monaco";
import { useAuthStore } from "../store/useAuthStore";
import { useExplorerStore } from "../store/useExplorerStore";
import { useSettingsStore } from "../store/useSettingsStore";
import {
  clampAutocompleteDebounceMs,
  waitForAutocompleteDebounce,
} from "./bq-autocomplete-debounce";
import {
  buildColumnSortText,
  type ColumnOrderMode,
  detectCompletionContext,
  extractReferencedTables,
} from "./bq-sql-context";
import {
  parseCtesAndScope,
  resolveCteColumnsMap,
  resolveSourceColumns,
  type ResolvedColumn,
} from "./bq-cte-parser";
import { BIGQUERY_LANGUAGE_ID } from "./bq-sql-language";
import type { CachedColumnInfo } from "../types/ipc";
import { isOffsetInsideSqlMarkdown } from "./sql-markdown-blocks";
import { resolveFavouriteDisplay } from "./favourites-tree";
import { prepareSnippetForInsertion } from "./sql-snippets";
import {
  ensureTableSchemaCached,
  prefetchSchemasForSql,
} from "./table-schema-prefetch";
import { tauriApi } from "./tauri-api";

const SQL_KEYWORDS = [
  "SELECT", "FROM", "WHERE", "GROUP BY", "HAVING", "ORDER BY", "LIMIT", "OFFSET",
  "QUALIFY", "WITH", "JOIN", "LEFT JOIN", "INNER JOIN", "CROSS JOIN", "UNNEST",
  "ON", "USING", "AS", "DISTINCT", "CASE", "WHEN", "THEN", "ELSE", "END",
  "CREATE TEMP TABLE", "CREATE OR REPLACE TABLE", "DECLARE", "SET", "CALL",
  "COUNT", "SUM", "AVG", "MIN", "MAX", "COALESCE", "SAFE_DIVIDE", "PARSE_JSON",
  "JSON_VALUE", "DATE_TRUNC", "TIMESTAMP_TRUNC", "ARRAY_AGG", "STRING_AGG",
];

let registered = false;

export function registerBigQueryCompletionProvider(): void {
  if (registered) return;
  registered = true;

  monaco.languages.registerCompletionItemProvider(BIGQUERY_LANGUAGE_ID, {
    triggerCharacters: [".", "`", " "],
    provideCompletionItems: async (model, position, context, token) => {
      if (token.isCancellationRequested) {
        return { suggestions: [] };
      }

      const fullText = model.getValue();
      const cursorOffset = model.getOffsetAt(position);
      if (isOffsetInsideSqlMarkdown(fullText, cursorOffset)) {
        return { suggestions: [] };
      }

      const debounceMs = clampAutocompleteDebounceMs(
        useSettingsStore.getState().settings.autocompleteDebounceMs
      );
      if (
        debounceMs > 0 &&
        context.triggerKind === monaco.languages.CompletionTriggerKind.TriggerCharacter
      ) {
        const shouldContinue = await waitForAutocompleteDebounce(
          debounceMs,
          token
        );
        if (!shouldContinue || token.isCancellationRequested) {
          return { suggestions: [] };
        }
      }

      const linePrefix = model.getValueInRange({
        startLineNumber: position.lineNumber,
        startColumn: 1,
        endLineNumber: position.lineNumber,
        endColumn: position.column,
      });

      const ctx = detectCompletionContext(linePrefix);
      const word = model.getWordUntilPosition(position);
      const range: monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      const columnOrder: ColumnOrderMode =
        useSettingsStore.getState().settings.autocompleteColumnOrder === "alphabetical"
          ? "alphabetical"
          : "schema";
      const defaultProjectId = useAuthStore.getState().profile?.billingProjectId;

      const suggestions: monaco.languages.CompletionItem[] = [];

      if (ctx.kind === "dataset_for_project") {
        try {
          const datasets = await tauriApi.explorerListDatasets({
            projectId: ctx.projectId,
            filter: ctx.prefix || undefined,
            limit: 80,
          });
          if (token.isCancellationRequested) {
            return { suggestions: [] };
          }
          for (const ds of datasets.items) {
            suggestions.push({
              label: ds.datasetId,
              kind: monaco.languages.CompletionItemKind.Folder,
              insertText: ds.datasetId,
              detail: `Dataset (${ds.location ?? ctx.projectId})`,
              range,
            });
          }
        } catch {
          // ignore
        }
        return { suggestions };
      }

      if (ctx.kind === "resource_for_dataset") {
        try {
          const resources = await tauriApi.explorerListResources({
            projectId: ctx.projectId,
            datasetId: ctx.datasetId,
            filter: ctx.prefix || undefined,
            limit: 100,
          });
          if (token.isCancellationRequested) {
            return { suggestions: [] };
          }
          for (const res of resources.items) {
            suggestions.push({
              label: res.resourceName,
              kind:
                res.resourceType === "ROUTINE"
                  ? monaco.languages.CompletionItemKind.Function
                  : monaco.languages.CompletionItemKind.Class,
              insertText: res.resourceName,
              detail: res.resourceType,
              range,
            });
          }
        } catch {
          // ignore
        }
        return { suggestions };
      }

      if (ctx.kind === "table_search") {
        const scope = parseCtesAndScope(fullText, cursorOffset, defaultProjectId);
        const hasOpeningBacktick = /`[^`]*$/.test(linePrefix);
        for (const cte of scope.visibleCtes) {
          suggestions.push({
            label: cte.name,
            kind: monaco.languages.CompletionItemKind.Interface,
            insertText: hasOpeningBacktick ? `${cte.name}\`` : cte.name,
            detail: "CTE",
            sortText: `0_cte_${cte.name.toLowerCase()}`,
            range,
          });
        }

        try {
          const hits = await tauriApi.explorerSearchResources(ctx.prefix, 40);
          if (token.isCancellationRequested) {
            return { suggestions: [] };
          }
          for (const hit of hits) {
            const insertText = hasOpeningBacktick
              ? `${hit.fqn}\``
              : `\`${hit.fqn}\``;
            suggestions.push({
              label: hit.fqn,
              kind:
                hit.resourceType === "DATASET"
                  ? monaco.languages.CompletionItemKind.Folder
                  : monaco.languages.CompletionItemKind.Class,
              insertText,
              detail: hit.resourceType,
              sortText: `1_${hit.fqn.toLowerCase()}`,
              range,
            });
          }
        } catch {
          // ignore
        }
        return { suggestions };
      }

      const scope = parseCtesAndScope(fullText, cursorOffset, defaultProjectId);
      const refs = extractReferencedTables(scope.statementSql, defaultProjectId);

      // Collect unique BigQuery table tuples from both statement refs and activeSources
      const tupleMap = new Map<string, [string, string, string]>();
      for (const r of refs) {
        tupleMap.set(`${r.projectId}.${r.datasetId}.${r.tableName}`, [
          r.projectId,
          r.datasetId,
          r.tableName,
        ]);
      }
      for (const src of scope.activeSources) {
        if (src.kind === "table") {
          tupleMap.set(`${src.projectId}.${src.datasetId}.${src.tableName}`, [
            src.projectId,
            src.datasetId,
            src.tableName,
          ]);
        }
      }
      const tuples = Array.from(tupleMap.values());

      if (refs.length > 0 || scope.visibleCtes.length > 0 || scope.activeSources.length > 0) {
        try {
          let colMap: Record<string, CachedColumnInfo[]> =
            tuples.length > 0
              ? await tauriApi.explorerGetColumnsBatch(tuples)
              : {};
          if (token.isCancellationRequested) {
            return { suggestions: [] };
          }

          let cteColumnsMap = resolveCteColumnsMap(
            scope.allCtes,
            colMap,
            defaultProjectId
          );

          const formatResolvedDetail = (col: ResolvedColumn): string => {
            if (col.sourceKind === "cte") {
              return col.dataType
                ? `${col.dataType} · CTE ${col.sourceName}`
                : `CTE · ${col.sourceName}`;
            }
            if (col.sourceKind === "subquery") {
              return col.dataType
                ? `${col.dataType} · subquery`
                : "Subquery column";
            }
            return `${col.dataType ?? "COLUMN"} · ${col.sourceName}`;
          };

          if (ctx.kind === "alias_columns") {
            const targetAliasLower = ctx.alias.toLowerCase();
            const matchedSource = scope.activeSources.find((s) => {
              if (s.alias?.toLowerCase() === targetAliasLower) return true;
              if (s.kind === "cte") {
                return s.cteName.toLowerCase() === targetAliasLower;
              }
              if (s.kind === "table") {
                return s.tableName.toLowerCase() === targetAliasLower;
              }
              return false;
            });

            if (matchedSource) {
              if (matchedSource.kind === "table") {
                const targetKey = `${matchedSource.projectId}.${matchedSource.datasetId}.${matchedSource.tableName}`;
                let cols = colMap[targetKey] ?? [];
                if (cols.length === 0 && !matchedSource.tableName.includes("*")) {
                  const loaded = await ensureTableSchemaCached(
                    matchedSource.projectId,
                    matchedSource.datasetId,
                    matchedSource.tableName,
                    { skipCacheCheck: true }
                  );
                  if (loaded) {
                    const refreshed = await tauriApi.explorerGetColumnsBatch([
                      [
                        matchedSource.projectId,
                        matchedSource.datasetId,
                        matchedSource.tableName,
                      ],
                    ]);
                    cols = refreshed[targetKey] ?? [];
                  }
                }
                cols.forEach((col, colIndex) => {
                  suggestions.push({
                    label: col.columnPath,
                    kind: monaco.languages.CompletionItemKind.Field,
                    insertText: col.columnPath,
                    detail: `${col.dataType} (${col.mode})`,
                    documentation: col.description ?? undefined,
                    sortText: buildColumnSortText(
                      columnOrder,
                      0,
                      col.ordinalPos,
                      col.columnPath,
                      colIndex
                    ),
                    range,
                  });
                });
                return { suggestions };
              }

              const resolvedCols = resolveSourceColumns(
                matchedSource,
                cteColumnsMap,
                colMap,
                defaultProjectId
              );
              resolvedCols.forEach((col, colIndex) => {
                suggestions.push({
                  label: col.name,
                  kind: monaco.languages.CompletionItemKind.Field,
                  insertText: col.name,
                  detail: formatResolvedDetail(col),
                  documentation: col.description ?? undefined,
                  sortText: buildColumnSortText(
                    columnOrder,
                    0,
                    col.ordinalPos,
                    col.name,
                    colIndex
                  ),
                  range,
                });
              });
              return { suggestions };
            }

            // Fallback to statement-level BigQuery table refs (e.g. UPDATE/MERGE)
            const targetRef = refs.find(
              (r) =>
                r.alias?.toLowerCase() === targetAliasLower ||
                r.tableName.toLowerCase() === targetAliasLower
            );
            if (targetRef) {
              const targetKey = `${targetRef.projectId}.${targetRef.datasetId}.${targetRef.tableName}`;
              let cols = colMap[targetKey] ?? [];
              if (cols.length === 0 && !targetRef.tableName.includes("*")) {
                const loaded = await ensureTableSchemaCached(
                  targetRef.projectId,
                  targetRef.datasetId,
                  targetRef.tableName,
                  { skipCacheCheck: true }
                );
                if (loaded) {
                  const refreshed = await tauriApi.explorerGetColumnsBatch([
                    [targetRef.projectId, targetRef.datasetId, targetRef.tableName],
                  ]);
                  cols = refreshed[targetKey] ?? [];
                }
              }
              cols.forEach((col, colIndex) => {
                suggestions.push({
                  label: col.columnPath,
                  kind: monaco.languages.CompletionItemKind.Field,
                  insertText: col.columnPath,
                  detail: `${col.dataType} (${col.mode})`,
                  documentation: col.description ?? undefined,
                  sortText: buildColumnSortText(
                    columnOrder,
                    0,
                    col.ordinalPos,
                    col.columnPath,
                    colIndex
                  ),
                  range,
                });
              });
              return { suggestions };
            }
          }

          const hasMissingRef = refs.some((r) => {
            if (r.tableName.includes("*")) return false;
            const key = `${r.projectId}.${r.datasetId}.${r.tableName}`;
            return (colMap[key]?.length ?? 0) === 0;
          });
          if (hasMissingRef && tuples.length > 0) {
            const prefetchPromise = prefetchSchemasForSql(
              scope.statementSql,
              defaultProjectId
            );
            if (
              context.triggerKind === monaco.languages.CompletionTriggerKind.Invoke
            ) {
              await Promise.race([
                prefetchPromise,
                new Promise<void>((resolve) => setTimeout(resolve, 1200)),
              ]);
              colMap = await tauriApi.explorerGetColumnsBatch(tuples);
              if (token.isCancellationRequested) {
                return { suggestions: [] };
              }
              cteColumnsMap = resolveCteColumnsMap(
                scope.allCtes,
                colMap,
                defaultProjectId
              );
            } else {
              void prefetchPromise;
            }
          }

          const seenCols = new Set<string>();
          if (scope.activeSources.length > 0) {
            scope.activeSources.forEach((src, sourceIndex) => {
              const cols = resolveSourceColumns(
                src,
                cteColumnsMap,
                colMap,
                defaultProjectId
              );
              cols.forEach((col, colIndex) => {
                if (seenCols.has(col.name)) return;
                seenCols.add(col.name);
                suggestions.push({
                  label: col.name,
                  kind: monaco.languages.CompletionItemKind.Field,
                  insertText: col.name,
                  detail: formatResolvedDetail(col),
                  documentation: col.description ?? undefined,
                  sortText: buildColumnSortText(
                    columnOrder,
                    sourceIndex,
                    col.ordinalPos,
                    col.name,
                    colIndex
                  ),
                  range,
                });
              });
            });
          } else {
            refs.forEach((ref, tableIndex) => {
              const key = `${ref.projectId}.${ref.datasetId}.${ref.tableName}`;
              const cols = colMap[key] ?? [];
              cols.forEach((col, colIndex) => {
                if (seenCols.has(col.columnPath)) return;
                seenCols.add(col.columnPath);
                suggestions.push({
                  label: col.columnPath,
                  kind: monaco.languages.CompletionItemKind.Field,
                  insertText: col.columnPath,
                  detail: `${col.dataType} · ${ref.tableName}`,
                  documentation: col.description ?? undefined,
                  sortText: buildColumnSortText(
                    columnOrder,
                    tableIndex,
                    col.ordinalPos,
                    col.columnPath,
                    colIndex
                  ),
                  range,
                });
              });
            });
          }
        } catch {
          // ignore
        }
      }

      if (ctx.kind === "general") {
        const favourites = useExplorerStore.getState().favourites;
        for (const fav of favourites) {
          if (fav.kind !== "query" || !fav.sqlText?.trim()) continue;
          const trig = fav.trigger?.trim();
          if (!trig) continue;
          const display = resolveFavouriteDisplay(fav);
          const prepared = prepareSnippetForInsertion(fav.sqlText);
          suggestions.push({
            label: trig,
            kind: monaco.languages.CompletionItemKind.Snippet,
            insertText: prepared.text,
            insertTextRules: prepared.isSnippet
              ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
              : undefined,
            detail: `Favourite · ${display.primaryName}`,
            documentation: {
              value: `\`\`\`sql\n${fav.sqlText}\n\`\`\``,
            },
            filterText: `${trig} ${display.primaryName}`,
            sortText: `0_0_${trig.toLowerCase()}`,
            range,
          });
        }

        for (const kw of SQL_KEYWORDS) {
          suggestions.push({
            label: kw,
            kind: monaco.languages.CompletionItemKind.Keyword,
            insertText: kw,
            sortText: `1_${kw}`,
            range,
          });
        }
      }

      return { suggestions };
    },
  });
}
