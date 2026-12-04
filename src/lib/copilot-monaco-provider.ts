import * as monaco from "./monaco";
import { useAuthStore } from "../store/useAuthStore";
import { useCopilotStore } from "../store/useCopilotStore";
import { useSettingsStore } from "../store/useSettingsStore";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import { extractPrefetchableTables } from "./bq-sql-context";
import { BIGQUERY_LANGUAGE_ID } from "./bq-sql-language";
import {
  buildInlineDocumentUri,
  isBenignInlineError,
  normalizeInlineSuggestionText,
  resolveInlineDebounceMs,
  shouldRequestInlineCompletion,
} from "./copilot-inline";
import { normalizeIpcError, tauriApi } from "./tauri-api";

let registered = false;
let nextInlineSeq = 1;
const modelTabIdMap = new WeakMap<monaco.editor.ITextModel, string>();

export function registerCopilotModelTab(
  model: monaco.editor.ITextModel,
  tabId: string
): void {
  modelTabIdMap.set(model, tabId);
}

function collectCopilotSchemaTables(
  sql: string,
  shareSchemaContext: boolean
): [string, string, string][] {
  if (!shareSchemaContext) return [];
  const billingProjectId = useAuthStore.getState().profile?.billingProjectId;
  return extractPrefetchableTables(sql, billingProjectId).map((t) => [
    t.projectId,
    t.datasetId,
    t.tableName,
  ]);
}

/**
 * Pre-warms the Copilot language server (`didOpen`, `didFocus`, and schema context)
 * when switching tabs or opening a model so the first inline completion has zero cold-start delay.
 */
export function prewarmCopilotTabDocument(
  tabId: string,
  filePath: string | null | undefined,
  model: monaco.editor.ITextModel
): void {
  const settings = useSettingsStore.getState().settings;
  const copilotState = useCopilotStore.getState();
  if (
    !settings.copilotEnabled ||
    !settings.copilotInlineEnabled ||
    copilotState.status?.authStatus !== "OK"
  ) {
    return;
  }
  const sql = model.getValue();
  const uri = buildInlineDocumentUri(tabId, filePath);
  const schemaTables = collectCopilotSchemaTables(
    sql,
    settings.copilotShareSchemaContext
  );
  void tauriApi
    .copilotSyncDocument({
      uri,
      languageId: "sql",
      version: model.getVersionId(),
      text: sql,
      schemaTables,
    })
    .catch(() => {});
}

function resolveTabIdForModel(model: monaco.editor.ITextModel): string {
  const mapped = modelTabIdMap.get(model);
  if (mapped) return mapped;
  return useWorkspaceStore.getState().activeTabId || "default";
}

function waitWithCancellation(
  ms: number,
  token: monaco.CancellationToken
): Promise<boolean> {
  if (token.isCancellationRequested) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      sub.dispose();
      resolve(true);
    }, ms);
    const sub = token.onCancellationRequested(() => {
      window.clearTimeout(timer);
      sub.dispose();
      resolve(false);
    });
  });
}

export function registerCopilotInlineProvider(): void {
  if (registered) return;
  registered = true;

  monaco.editor.registerCommand(
    "betterquery.copilot.accepted",
    (_accessor, ...args: unknown[]) => {
      const commandId = typeof args[0] === "string" ? args[0] : null;
      const commandArguments = args[1] ?? null;
      void tauriApi
        .copilotNotifyAccepted({ commandId, commandArguments })
        .catch(() => {});
    }
  );

  monaco.languages.registerInlineCompletionsProvider(
    [BIGQUERY_LANGUAGE_ID, "sql"],
    {
      provideInlineCompletions: async (model, position, context, token) => {
        const settings = useSettingsStore.getState().settings;
        const copilotState = useCopilotStore.getState();
        const explicit =
          context.triggerKind ===
          monaco.languages.InlineCompletionTriggerKind.Explicit;

        const lineText = model.getLineContent(position.lineNumber);
        const linePrefix = lineText.slice(0, position.column - 1);
        const lineSuffix = lineText.slice(position.column - 1);
        const fullSql = model.getValue();

        const allowed = shouldRequestInlineCompletion({
          enabled: settings.copilotEnabled,
          inlineEnabled: settings.copilotInlineEnabled,
          paused: copilotState.inlinePaused,
          authenticated: copilotState.status?.authStatus === "OK",
          triggerMode: settings.copilotInlineTriggerMode,
          explicit,
          linePrefix,
          lineSuffix,
          fullSql,
        });

        if (!allowed) {
          return { items: [] };
        }

        if (!explicit) {
          const delayMs = resolveInlineDebounceMs(settings.copilotInlineDebounceMs);
          if (delayMs > 0) {
            const proceeded = await waitWithCancellation(delayMs, token);
            if (!proceeded || token.isCancellationRequested) {
              return { items: [] };
            }
          }
        }

        const tabId = resolveTabIdForModel(model);
        const tab = useWorkspaceStore.getState().tabs.find((t) => t.id === tabId);
        const uri = buildInlineDocumentUri(tabId, tab?.filePath);
        const version = model.getVersionId();
        const schemaTables = collectCopilotSchemaTables(
          fullSql,
          settings.copilotShareSchemaContext
        );

        const sel = context.selectedSuggestionInfo;
        const selectedCompletionInfo = sel
          ? {
              text: sel.text,
              startLine: Math.max(0, sel.range.startLineNumber - 1),
              startCharacter: Math.max(0, sel.range.startColumn - 1),
              endLine: Math.max(0, sel.range.endLineNumber - 1),
              endCharacter: Math.max(0, sel.range.endColumn - 1),
            }
          : null;

        const requestSeq = nextInlineSeq++;
        const cancelSub = token.onCancellationRequested(() => {
          void tauriApi.copilotInlineCancel(tabId, requestSeq).catch(() => {});
        });

        try {
          const rawItems = await tauriApi.copilotInlineComplete({
            tabId,
            requestSeq,
            uri,
            languageId: "sql",
            version,
            text: fullSql,
            schemaTables,
            line: position.lineNumber - 1,
            character: position.column - 1,
            triggerKind: explicit ? 1 : 2,
            tabSize: settings.editorTabSize || 2,
            insertSpaces: true,
            selectedCompletionInfo,
          });

          if (useCopilotStore.getState().inlineStatusMessage) {
            useCopilotStore.getState().setInlineStatusMessage(null);
          }

          if (token.isCancellationRequested) {
            return { items: [] };
          }

          const lineCount = model.getLineCount();
          const items: monaco.languages.InlineCompletion[] = [];
          for (const raw of rawItems) {
            const replacesLineSuffix =
              raw.endLine > position.lineNumber - 1 ||
              (raw.endLine === position.lineNumber - 1 &&
                raw.endCharacter > position.column - 1);
            const normalizedText = replacesLineSuffix
              ? raw.insertText
              : normalizeInlineSuggestionText(raw.insertText, lineSuffix);
            if (!normalizedText) continue;

            const startLine = Math.max(1, Math.min(lineCount, raw.startLine + 1));
            const endLine = Math.max(startLine, Math.min(lineCount, raw.endLine + 1));
            const startColumn = Math.max(
              1,
              Math.min(model.getLineMaxColumn(startLine), raw.startCharacter + 1)
            );
            const endColumn = Math.max(
              startLine === endLine ? startColumn : 1,
              Math.min(model.getLineMaxColumn(endLine), raw.endCharacter + 1)
            );

            items.push({
              insertText: normalizedText,
              range: new monaco.Range(
                startLine,
                startColumn,
                endLine,
                endColumn
              ),
              command: raw.commandId
                ? {
                    id: "betterquery.copilot.accepted",
                    title: "Copilot Completion Accepted",
                    arguments: [raw.commandId, raw.commandArguments],
                  }
                : undefined,
            });
          }

          return {
            items,
            enableForwardStability: true,
          };
        } catch (err) {
          const msg = normalizeIpcError(err).message;
          if (msg && !isBenignInlineError(msg)) {
            useCopilotStore.getState().setInlineStatusMessage(msg);
          }
          return { items: [] };
        } finally {
          cancelSub.dispose();
        }
      },

      handlePartialAccept: (_completions, item, acceptedCharacters) => {
        const ws = useWorkspaceStore.getState();
        const activeTab = ws.tabs.find((t) => t.id === ws.activeTabId);
        const uri = buildInlineDocumentUri(
          ws.activeTabId || "default",
          activeTab?.filePath
        );
        void tauriApi
          .copilotNotifyAccepted({
            uri,
            acceptedLength: acceptedCharacters,
          })
          .catch(() => {});
        void item;
      },

      freeInlineCompletions: () => {},
    }
  );
}
