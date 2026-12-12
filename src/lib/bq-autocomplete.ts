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
import { BIGQUERY_LANGUAGE_ID } from "./bq-sql-language";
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

      if (isOffsetInsideSqlMarkdown(model.getValue(), model.getOffsetAt(position))) {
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
        try {
          const hits = await tauriApi.explorerSearchResources(ctx.prefix, 40);
          if (token.isCancellationRequested) {
            return { suggestions: [] };
          }
          for (const hit of hits) {
            const hasOpeningBacktick = /`[^`]*$/.test(linePrefix);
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
              range,
            });
          }
        } catch {
          // ignore
        }
        return { suggestions };
      }

      const fullText = model.getValue();
      const refs = extractReferencedTables(fullText, defaultProjectId);
      if (refs.length > 0) {
        try {
          const tuples: [string, string, string][] = refs.map((r) => [
            r.projectId,
            r.datasetId,
            r.tableName,
          ]);
          let colMap = await tauriApi.explorerGetColumnsBatch(tuples);
          if (token.isCancellationRequested) {
            return { suggestions: [] };
          }

          if (ctx.kind === "alias_columns") {
            const targetRef = refs.find(
              (r) =>
                r.alias?.toLowerCase() === ctx.alias.toLowerCase() ||
                r.tableName.toLowerCase() === ctx.alias.toLowerCase()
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
          if (hasMissingRef) {
            const prefetchPromise = prefetchSchemasForSql(fullText, defaultProjectId);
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
            } else {
              void prefetchPromise;
            }
          }

          const seenCols = new Set<string>();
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
