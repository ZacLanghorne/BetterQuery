import * as monaco from "monaco-editor";
import { detectCompletionContext, extractReferencedTables } from "./bq-sql-context";
import { BIGQUERY_LANGUAGE_ID } from "./bq-sql-language";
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
    provideCompletionItems: async (model, position) => {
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

      const suggestions: monaco.languages.CompletionItem[] = [];

      if (ctx.kind === "dataset_for_project") {
        try {
          const datasets = await tauriApi.explorerListDatasets({
            projectId: ctx.projectId,
            filter: ctx.prefix || undefined,
            limit: 80,
          });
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

      const refs = extractReferencedTables(model.getValue());
      if (refs.length > 0) {
        try {
          const tuples: [string, string, string][] = refs.map((r) => [
            r.projectId,
            r.datasetId,
            r.tableName,
          ]);
          const colMap = await tauriApi.explorerGetColumnsBatch(tuples);

          if (ctx.kind === "alias_columns") {
            const targetRef = refs.find(
              (r) =>
                r.alias?.toLowerCase() === ctx.alias.toLowerCase() ||
                r.tableName.toLowerCase() === ctx.alias.toLowerCase()
            );
            if (targetRef) {
              const cols =
                colMap[
                  `${targetRef.projectId}.${targetRef.datasetId}.${targetRef.tableName}`
                ] ?? [];
              for (const col of cols) {
                suggestions.push({
                  label: col.columnPath,
                  kind: monaco.languages.CompletionItemKind.Field,
                  insertText: col.columnPath,
                  detail: `${col.dataType} (${col.mode})`,
                  range,
                });
              }
              return { suggestions };
            }
          }

          const seenCols = new Set<string>();
          for (const ref of refs) {
            const key = `${ref.projectId}.${ref.datasetId}.${ref.tableName}`;
            const cols = colMap[key] ?? [];
            for (const col of cols) {
              if (seenCols.has(col.columnPath)) continue;
              seenCols.add(col.columnPath);
              suggestions.push({
                label: col.columnPath,
                kind: monaco.languages.CompletionItemKind.Field,
                insertText: col.columnPath,
                detail: `${col.dataType} · ${ref.tableName}`,
                sortText: `0_${col.columnPath}`,
                range,
              });
            }
          }
        } catch {
          // ignore
        }
      }

      if (ctx.kind === "general") {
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
