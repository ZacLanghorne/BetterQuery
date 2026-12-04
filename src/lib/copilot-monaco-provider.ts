import * as monaco from "monaco-editor";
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
  shouldRequestInlineCompletion,
} from "./copilot-inline";
import { normalizeIpcError, tauriApi } from "./tauri-api";

let registered = false;
const modelTabIdMap = new WeakMap<monaco.editor.ITextModel, string>();

export function registerCopilotModelTab(
  model: monaco.editor.ITextModel,
  tabId: string
): void {
  modelTabIdMap.set(model, tabId);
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
          const delayMs = Math.max(
            150,
            Math.min(2000, settings.copilotInlineDebounceMs || 400)
          );
          const proceeded = await waitWithCancellation(delayMs, token);
          if (!proceeded || token.isCancellationRequested) {
            return { items: [] };
          }
        }

        const tabId = resolveTabIdForModel(model);
        const tab = useWorkspaceStore.getState().tabs.find((t) => t.id === tabId);
        const uri = buildInlineDocumentUri(tabId, tab?.filePath);
        const version = model.getVersionId();
        const billingProjectId =
          useAuthStore.getState().profile?.billingProjectId;

        const schemaTables: [string, string, string][] =
          settings.copilotShareSchemaContext
            ? extractPrefetchableTables(fullSql, billingProjectId).map((t) => [
                t.projectId,
                t.datasetId,
                t.tableName,
              ])
            : [];

        try {
          await tauriApi.copilotSyncDocument({
            uri,
            languageId: "sql",
            version,
            text: fullSql,
            schemaTables,
          });

          if (token.isCancellationRequested) {
            return { items: [] };
          }

          const rawItems = await tauriApi.copilotInlineComplete({
            tabId,
            uri,
            version,
            line: position.lineNumber - 1,
            character: position.column - 1,
            triggerKind: explicit ? 1 : 2,
            tabSize: settings.editorTabSize || 2,
            insertSpaces: true,
          });

          if (useCopilotStore.getState().inlineStatusMessage) {
            useCopilotStore.getState().setInlineStatusMessage(null);
          }

          if (token.isCancellationRequested) {
            return { items: [] };
          }

          const items: monaco.languages.InlineCompletion[] = [];
          for (const raw of rawItems) {
            const normalizedText = normalizeInlineSuggestionText(
              raw.insertText,
              lineSuffix
            );
            if (!normalizedText) continue;

            const startLine = Math.max(
              1,
              Math.min(model.getLineCount(), raw.startLine + 1)
            );
            const endLine = Math.max(
              startLine,
              Math.min(model.getLineCount(), raw.endLine + 1)
            );

            items.push({
              insertText: normalizedText,
              range: new monaco.Range(
                startLine,
                raw.startCharacter + 1,
                endLine,
                raw.endCharacter + 1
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
