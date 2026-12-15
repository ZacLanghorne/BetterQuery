import { openUrl } from "@tauri-apps/plugin-opener";
import {
  BarChart3,
  BookOpen,
  Clipboard,
  Columns3,
  Command,
  Copy,
  Download,
  FileJson,
  FileSpreadsheet,
  Play,
  Save,
  SaveAll,
  Scissors,
  Sparkles,
  Square,
  Star,
  TableProperties,
  Wand2,
} from "lucide-react";
import * as monaco from "../../lib/monaco";
import { useEffect, useRef, useState } from "react";
import { registerBigQueryCompletionProvider } from "../../lib/bq-autocomplete";
import { resolveQuickSuggestionsDelayMs } from "../../lib/bq-autocomplete-debounce";
import { AUTO_CAP_TRIGGERS, findAutoCapitalizeEdit } from "../../lib/bq-auto-capitalize";
import {
  collectRestrictedColumnSpansForTab,
  mapDiagnosticsToMonacoMarkers,
} from "../../lib/bq-diagnostics";
import {
  collectDryRunErrorText,
  findRestrictedColumnSpansInSql,
  parseRestrictedColumnErrors,
} from "../../lib/bq-error-utils";
import {
  prewarmCopilotTabDocument,
  registerCopilotInlineProvider,
  registerCopilotModelTab,
} from "../../lib/copilot-monaco-provider";
import { formatBigQuerySql } from "../../lib/bq-sql-formatter";
import {
  BIGQUERY_LANGUAGE_ID,
  ensureMonacoBigQuerySetup,
  monacoThemeForEffectiveTheme,
} from "../../lib/bq-sql-language";
import { splitBigQueryStatements } from "../../lib/bq-statement-splitter";
import {
  clearActiveDragPayload,
  isSqlInsertableDragPayload,
  readBetterQueryDrag,
} from "../../lib/drag-payload";
import {
  disposeClosedTabModels,
  getExistingTabModel,
  getOrCreateTabModel,
  getTabViewState,
  saveTabViewState,
} from "../../lib/monaco-models";
import { languageIdForFilename } from "../../lib/path-utils";
import type { EditorPane } from "../../lib/split-tabs";
import {
  prepareSnippetForInsertion,
  rankFavouriteSnippets,
} from "../../lib/sql-snippets";
import { findSqlObjectReferenceAtColumn } from "../../lib/sql-object-ref";
import {
  findMarkdownLinkAtPosition,
  findSqlMarkdownBlocks,
} from "../../lib/sql-markdown-blocks";
import {
  ensureTableSchemaCached,
  prefetchSchemasForSql,
} from "../../lib/table-schema-prefetch";
import { tauriApi } from "../../lib/tauri-api";
import {
  buildWildcardExpansionEdit,
  findExpandableWildcardAtOffset,
  type ExpandableWildcardTarget,
} from "../../lib/bq-wildcard-expand";
import { openSaveQueryFavouriteModal } from "../explorer/SaveQueryFavouriteModal";
import { runAndExportQuery } from "../../lib/result-export";
import { useAuthStore } from "../../store/useAuthStore";
import { useCopilotStore } from "../../store/useCopilotStore";
import { useEdaStore } from "../../store/useEdaStore";
import { useExplorerStore } from "../../store/useExplorerStore";
import { useFilesStore } from "../../store/useFilesStore";
import {
  clampEditorFontSize,
  formatterOptionsFromSettings,
  useSettingsStore,
} from "../../store/useSettingsStore";
import { useToastStore } from "../../store/useToastStore";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { ContextMenu, type ContextMenuItem, type ContextMenuState } from "../ui/ContextMenu";
import {
  setEditorHiddenAreas,
  SqlMarkdownLiveBlocks,
} from "./SqlMarkdownLiveBlocks";

export interface SqlEditorProps {
  tabId: string;
  pane: EditorPane;
  isFocusedPane: boolean;
}

function triggerSchemaPrefetch(sql: string): void {
  const currentProfile = useAuthStore.getState().profile;
  if (!currentProfile) return;
  void prefetchSchemasForSql(sql, currentProfile.billingProjectId);
}

function insertOrWrapMarkdownNote(
  instance: monaco.editor.IStandaloneCodeEditor
): void {
  const model = instance.getModel();
  if (!model) return;
  const sel = instance.getSelection();
  if (sel && !sel.isEmpty()) {
    const selectedText = model.getValueInRange(sel);
    const wrapped = `/*md\n${selectedText}\n*/`;
    instance.pushUndoStop();
    instance.executeEdits("betterquery-insert-md", [
      { range: sel, text: wrapped, forceMoveMarkers: true },
    ]);
    instance.pushUndoStop();
    instance.focus();
    return;
  }

  const pos = instance.getPosition() ?? model.getFullModelRange().getEndPosition();
  const lineText = model.getLineContent(pos.lineNumber);
  const indent = /^([ \t]*)/.exec(lineText)?.[1] ?? "";
  const isEmptyOrWhitespaceLine = lineText.trim() === "";
  const prefix = isEmptyOrWhitespaceLine ? "" : "\n";
  const snippet = `${prefix}${indent}/*md\n${indent}# \n${indent}*/`;
  const insertRange = new monaco.Range(
    pos.lineNumber,
    pos.column,
    pos.lineNumber,
    pos.column
  );
  const startOffset = model.getOffsetAt(pos);
  instance.pushUndoStop();
  instance.executeEdits("betterquery-insert-md", [
    { range: insertRange, text: snippet, forceMoveMarkers: true },
  ]);
  instance.pushUndoStop();
  const cursorOffset =
    startOffset + prefix.length + indent.length + "/*md\n".length + indent.length + "# ".length;
  const targetPos = model.getPositionAt(cursorOffset);
  instance.setPosition(targetPos);
  instance.revealPositionInCenterIfOutsideViewport(targetPos);
  instance.focus();
}

async function expandWildcardInEditor(
  instance: monaco.editor.IStandaloneCodeEditor,
  explicitTarget?: ExpandableWildcardTarget | null
): Promise<void> {
  const model = instance.getModel();
  if (!model) return;

  const fullSql = model.getValue();
  const pos = instance.getPosition();
  const sel = instance.getSelection();
  const defaultProjectId = useAuthStore.getState().profile?.billingProjectId;
  const showToast = useToastStore.getState().showToast;

  const target =
    explicitTarget ??
    (pos
      ? findExpandableWildcardAtOffset(
          fullSql,
          model.getOffsetAt(pos),
          defaultProjectId,
          sel && !sel.isEmpty()
            ? {
                startOffset: model.getOffsetAt(sel.getStartPosition()),
                endOffset: model.getOffsetAt(sel.getEndPosition()),
              }
            : null
        )
      : null);

  if (!target) {
    showToast("Place the cursor on SELECT * or alias.* to expand columns", "info");
    return;
  }

  try {
    const tuples: [string, string, string][] = target.requiredTables.map((t) => [
      t.projectId,
      t.datasetId,
      t.tableName,
    ]);
    let colMap =
      tuples.length > 0 ? await tauriApi.explorerGetColumnsBatch(tuples) : {};

    const missing = target.requiredTables.filter(
      (t) =>
        !t.tableName.includes("*") &&
        (colMap[`${t.projectId}.${t.datasetId}.${t.tableName}`]?.length ?? 0) === 0
    );
    if (missing.length > 0) {
      const loaded = await Promise.all(
        missing.map((t) =>
          ensureTableSchemaCached(t.projectId, t.datasetId, t.tableName, {
            skipCacheCheck: true,
          })
        )
      );
      if (loaded.some(Boolean) && tuples.length > 0) {
        colMap = await tauriApi.explorerGetColumnsBatch(tuples);
      }
    }

    const fmtOpts = formatterOptionsFromSettings(
      useSettingsStore.getState().settings
    );
    const edit = buildWildcardExpansionEdit(fullSql, target, colMap, {
      defaultProjectId,
      indentSize: fmtOpts.indentSize,
      commaStyle: fmtOpts.commaStyle,
    });

    if (!edit) {
      showToast(
        "Could not resolve columns for wildcard — check that the referenced table or CTE has known columns.",
        "info"
      );
      return;
    }

    const currentModel = instance.getModel();
    if (!currentModel || currentModel !== model) return;
    const currentSql = currentModel.getValue();
    if (
      currentSql.slice(edit.startOffset, edit.endOffset) !==
      fullSql.slice(edit.startOffset, edit.endOffset)
    ) {
      showToast("SQL changed before wildcard expansion completed", "info");
      return;
    }

    const startPos = currentModel.getPositionAt(edit.startOffset);
    const endPos = currentModel.getPositionAt(edit.endOffset);
    const range = new monaco.Range(
      startPos.lineNumber,
      startPos.column,
      endPos.lineNumber,
      endPos.column
    );

    instance.pushUndoStop();
    instance.executeEdits("betterquery-expand-wildcard", [
      { range, text: edit.replacementText, forceMoveMarkers: true },
    ]);
    instance.pushUndoStop();
    instance.focus();
  } catch (err) {
    showToast(
      `Failed to expand wildcard: ${err instanceof Error ? err.message : String(err)}`,
      "error"
    );
  }
}

export function SqlEditor({ tabId, pane, isFocusedPane }: SqlEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const [editorInstance, setEditorInstance] =
    useState<monaco.editor.IStandaloneCodeEditor | null>(null);
  const dryRunTimerRef = useRef<number | null>(null);
  const schemaPrefetchTimerRef = useRef<number | null>(null);
  const tabIdRef = useRef<string>(tabId);
  const attachedTabIdRef = useRef<string>("");
  const paneRef = useRef<EditorPane>(pane);
  const isFocusedPaneRef = useRef<boolean>(isFocusedPane);
  const isAutoCapitalizingRef = useRef(false);
  const isAutoClosingMdRef = useRef(false);
  const dropDecorationsRef =
    useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const ctrlHoverDecorationsRef =
    useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const restrictedDecorationsRef =
    useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const [dropHintLabel, setDropHintLabel] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const {
    tabs,
    setTabSql,
    setTabSelection,
    setTabCursorOffset,
    triggerDryRun,
    focusPane,
  } = useWorkspaceStore();
  const { profile } = useAuthStore();
  const { settings, effectiveTheme } = useSettingsStore();
  const markdownRenderEnabled = settings.editorRenderMarkdown;
  const markdownRenderEnabledRef = useRef(markdownRenderEnabled);
  markdownRenderEnabledRef.current = markdownRenderEnabled;

  const activeTab = tabs.find((t) => t.id === tabId);
  tabIdRef.current = tabId;
  paneRef.current = pane;
  isFocusedPaneRef.current = isFocusedPane;

  // Mount Monaco editor once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    ensureMonacoBigQuerySetup();
    registerBigQueryCompletionProvider();
    registerCopilotInlineProvider();

    const initialSettingsState = useSettingsStore.getState();
    const initialSettings = initialSettingsState.settings;
    const initialFontSize = clampEditorFontSize(initialSettings.editorFontSize);

    const instance = monaco.editor.create(el, {
      model: null,
      contextmenu: false,
      theme: monacoThemeForEffectiveTheme(initialSettingsState.effectiveTheme),
      automaticLayout: true,
      minimap: { enabled: initialSettings.editorShowMinimap },
      fontSize: initialFontSize,
      lineHeight: Math.round(initialFontSize * 1.55),
      fontFamily: '"Cascadia Code", "JetBrains Mono", Consolas, monospace',
      fontLigatures: initialSettings.editorFontLigatures,
      wordWrap: initialSettings.editorWordWrap ? "on" : "off",
      scrollBeyondLastLine: false,
      tabSize: initialSettings.editorTabSize || 2,
      renderLineHighlight: "line",
      padding: { top: 10, bottom: 10 },
      suggestOnTriggerCharacters: initialSettings.editorAutocomplete,
      quickSuggestions: initialSettings.editorAutocomplete,
      quickSuggestionsDelay: resolveQuickSuggestionsDelayMs(
        initialSettings.autocompleteDebounceMs
      ),
      inlineSuggest: {
        enabled: true,
        mode: "subwordSmart",
      },
    });
    editorRef.current = instance;
    setEditorInstance(instance);

    const syncCursorAndSelection = () => {
      const id = tabIdRef.current;
      const model = instance.getModel();
      if (!id || !model) return;
      const pos = instance.getPosition();
      if (pos) {
        setTabCursorOffset(id, model.getOffsetAt(pos));
      }
      const sel = instance.getSelection();
      if (!sel || sel.isEmpty()) {
        setTabSelection(id, "");
      } else {
        setTabSelection(id, model.getValueInRange(sel));
      }
    };

    instance.addAction({
      id: "betterquery.run-query",
      label: "Run Statement Under Cursor or Selection",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
      run: () => {
        const id = tabIdRef.current;
        if (!id) return;
        syncCursorAndSelection();
        void useWorkspaceStore.getState().executeQuery(id, "current");
      },
    });

    instance.addAction({
      id: "betterquery.run-all-script",
      label: "Run Entire Script",
      keybindings: [
        monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter,
      ],
      run: () => {
        const id = tabIdRef.current;
        if (!id) return;
        void useWorkspaceStore.getState().executeQuery(id, "all");
      },
    });

    instance.addAction({
      id: "betterquery.dry-run",
      label: "Run Dry Run Estimate",
      keybindings: [
        monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyD,
      ],
      run: () => {
        const id = tabIdRef.current;
        if (id) void useWorkspaceStore.getState().triggerDryRun(id);
      },
    });

    instance.addAction({
      id: "betterquery.format-sql",
      label: "Format BigQuery SQL",
      keybindings: [
        monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyF,
      ],
      run: () => {
        const model = instance.getModel();
        if (!model) return;
        const fmtOpts = formatterOptionsFromSettings(
          useSettingsStore.getState().settings
        );
        const formatted = formatBigQuerySql(model.getValue(), fmtOpts);
        if (!formatted || formatted === model.getValue()) return;
        instance.executeEdits("betterquery-format", [
          {
            range: model.getFullModelRange(),
            text: formatted,
            forceMoveMarkers: true,
          },
        ]);
      },
    });

    instance.addAction({
      id: "betterquery.expand-wildcard",
      label: "Expand Wildcard (*) to Columns",
      run: () => {
        void expandWildcardInEditor(instance);
      },
    });

    instance.addAction({
      id: "betterquery.editor-zoom-in",
      label: "Increase Editor Font Size",
      run: () => {
        void useSettingsStore.getState().adjustEditorFontSize(1);
      },
    });

    instance.addAction({
      id: "betterquery.editor-zoom-out",
      label: "Decrease Editor Font Size",
      run: () => {
        void useSettingsStore.getState().adjustEditorFontSize(-1);
      },
    });

    instance.addAction({
      id: "betterquery.editor-zoom-reset",
      label: "Reset Editor Font Size",
      run: () => {
        void useSettingsStore.getState().resetEditorFontSize();
      },
    });

    instance.addAction({
      id: "betterquery.save-file",
      label: "Save Script",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: () => {
        const id = tabIdRef.current;
        if (!id) return;
        const root = useFilesStore.getState().rootPath;
        void useWorkspaceStore
          .getState()
          .saveTab(id, root)
          .then((saved) => {
            if (saved && root) void useFilesStore.getState().refreshAllOpenDirs();
          });
      },
    });

    instance.addAction({
      id: "betterquery.save-file-as",
      label: "Save Script As...",
      keybindings: [
        monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyS,
      ],
      run: () => {
        const id = tabIdRef.current;
        if (!id) return;
        const root = useFilesStore.getState().rootPath;
        void useWorkspaceStore
          .getState()
          .saveTabAs(id, root)
          .then((saved) => {
            if (saved && root) void useFilesStore.getState().refreshAllOpenDirs();
          });
      },
    });

    instance.addAction({
      id: "betterquery.toggle-split",
      label: "Toggle Split Editor",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Backslash],
      run: () => {
        void useWorkspaceStore.getState().toggleSplit(tabIdRef.current);
      },
    });

    instance.addAction({
      id: "betterquery.copilot.trigger-inline",
      label: "Trigger GitHub Copilot Inline Suggestion",
      keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.Backslash],
      run: () => {
        instance.trigger(
          "betterquery",
          "editor.action.inlineSuggest.trigger",
          {}
        );
      },
    });

    instance.addAction({
      id: "betterquery.open-template-picker",
      label: "Insert Favourite SQL Template / Snippet",
      keybindings: [
        monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.Space,
      ],
      run: () => {
        const model = instance.getModel();
        const pos = instance.getPosition();
        const explorer = useExplorerStore.getState();
        let initialQuery = "";
        let replaceWord: string | null = null;
        if (model && pos) {
          const word = model.getWordUntilPosition(pos);
          if (word.word.trim().length > 0 && word.endColumn === pos.column) {
            const matches = rankFavouriteSnippets(
              explorer.favourites,
              explorer.favouriteFolders,
              word.word
            );
            if (matches.length > 0) {
              initialQuery = word.word;
              replaceWord = word.word;
            }
          }
        }
        explorer.openTemplatePicker({ initialQuery, replaceWord });
      },
    });

    instance.addAction({
      id: "betterquery.insert-markdown-note",
      label: "Insert or Wrap Selection in Markdown Note",
      keybindings: [
        monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyM,
      ],
      run: () => {
        insertOrWrapMarkdownNote(instance);
      },
    });

    instance.addAction({
      id: "betterquery.toggle-markdown-render",
      label: "Toggle SQL Markdown Rendering",
      keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.KeyM],
      run: () => {
        const settingsState = useSettingsStore.getState();
        const next = !settingsState.settings.editorRenderMarkdown;
        void settingsState.updateSettings({
          ...settingsState.settings,
          editorRenderMarkdown: next,
        });
        useToastStore
          .getState()
          .showToast(
            `SQL Markdown: ${next ? "Rendered" : "Raw"}`,
            "info"
          );
      },
    });

    instance.addAction({
      id: "betterquery.open-eda",
      label: "BetterQuery: Explore Query Output (EDA)",
      run: () => {
        const ws = useWorkspaceStore.getState();
        const activeTab = ws.tabs.find((t) => t.id === tabIdRef.current);
        const model = instance.getModel();
        if (!activeTab || !model) return;
        const sel = instance.getSelection();
        const sql =
          sel && !sel.isEmpty()
            ? model.getValueInRange(sel)
            : model.getValue();
        if (!sql.trim()) return;
        const loc =
          ws.sessionLocked && ws.sessionLocation
            ? ws.sessionLocation
            : activeTab.location;
        void useEdaStore.getState().openForSql({
          sql,
          location: loc,
          sessionId: activeTab.sessionEnabled ? activeTab.sessionId : null,
          queryParameters: activeTab.queryParameters,
          label: activeTab.title,
        });
      },
    });

    instance.addAction({
      id: "betterquery.collapse-markdown-block",
      label: "Collapse Active Markdown Note",
      keybindings: [monaco.KeyCode.Escape],
      precondition:
        "!suggestWidgetVisible && !findInputFocussed && !inSnippetMode && !parameterHintsVisible && !inlineSuggestionVisible",
      run: () => {
        if (!markdownRenderEnabledRef.current) return;
        const model = instance.getModel();
        const pos = instance.getPosition();
        if (!model || !pos || model.getLanguageId() !== BIGQUERY_LANGUAGE_ID) {
          return;
        }
        const block = findSqlMarkdownBlocks(model.getValue()).find(
          (b) => pos.lineNumber >= b.startLine && pos.lineNumber <= b.endLine
        );
        if (!block) return;
        const targetLine =
          block.endLine < model.getLineCount()
            ? block.endLine + 1
            : block.startLine > 1
              ? block.startLine - 1
              : null;
        if (targetLine === null) return;
        instance.setPosition({ lineNumber: targetLine, column: 1 });
        instance.revealPositionInCenterIfOutsideViewport({
          lineNumber: targetLine,
          column: 1,
        });
      },
    });

    const focusSub = instance.onDidFocusEditorWidget(() => {
      if (!isFocusedPaneRef.current) {
        useWorkspaceStore.getState().focusPane(paneRef.current);
      }
    });

    const contentSub = instance.onDidChangeModelContent((e) => {
      const id = tabIdRef.current;
      const model = instance.getModel();
      if (!id || !model) return;

      const currentSettings = useSettingsStore.getState().settings;

      // Smart `/*md` + Enter auto-close for plain-text Markdown blocks
      if (
        !isAutoClosingMdRef.current &&
        !e.isUndoing &&
        !e.isRedoing &&
        !e.isFlush &&
        model.getLanguageId() === BIGQUERY_LANGUAGE_ID &&
        e.changes.length === 1
      ) {
        const change = e.changes[0];
        if (change.text === "\n" || change.text === "\r\n") {
          const prevLineNum = change.range.startLineNumber;
          const prevLineText = model.getLineContent(prevLineNum);
          if (/^[ \t]*\/\*md[ \t]*$/i.test(prevLineText)) {
            const newLineNum = prevLineNum + 1;
            if (newLineNum <= model.getLineCount()) {
              const afterText = model.getValueInRange({
                startLineNumber: newLineNum,
                startColumn: 1,
                endLineNumber: model.getLineCount(),
                endColumn: model.getLineMaxColumn(model.getLineCount()),
              });
              const nextClose = afterText.indexOf("*/");
              const nextOpen = afterText.indexOf("/*");
              const needsClose =
                nextClose === -1 || (nextOpen !== -1 && nextOpen < nextClose);
              if (needsClose) {
                const indent = /^([ \t]*)/.exec(prevLineText)?.[1] ?? "";
                const maxCol = model.getLineMaxColumn(newLineNum);
                isAutoClosingMdRef.current = true;
                try {
                  instance.executeEdits("betterquery-md-autoclose", [
                    {
                      range: new monaco.Range(
                        newLineNum,
                        maxCol,
                        newLineNum,
                        maxCol
                      ),
                      text: `\n${indent}*/`,
                      forceMoveMarkers: false,
                    },
                  ]);
                  instance.setPosition({
                    lineNumber: newLineNum,
                    column: indent.length + 1,
                  });
                } finally {
                  isAutoClosingMdRef.current = false;
                }
              }
            }
          }
        }
      }

      if (
        currentSettings.autoCapitalizeKeywords &&
        !isAutoCapitalizingRef.current &&
        !e.isUndoing &&
        !e.isRedoing &&
        !e.isFlush &&
        model.getLanguageId() === BIGQUERY_LANGUAGE_ID &&
        e.changes.length === 1
      ) {
        const change = e.changes[0];
        if (AUTO_CAP_TRIGGERS.has(change.text)) {
          const textBeforeTrigger = model
            .getValue()
            .slice(0, change.rangeOffset);
          const edit = findAutoCapitalizeEdit(textBeforeTrigger);
          if (edit) {
            isAutoCapitalizingRef.current = true;
            try {
              const startPos = model.getPositionAt(edit.startOffset);
              const endPos = model.getPositionAt(edit.endOffset);
              instance.executeEdits("betterquery-autocap", [
                {
                  range: new monaco.Range(
                    startPos.lineNumber,
                    startPos.column,
                    endPos.lineNumber,
                    endPos.column
                  ),
                  text: edit.replacement,
                  forceMoveMarkers: true,
                },
              ]);
            } finally {
              isAutoCapitalizingRef.current = false;
            }
          }
        }
      }

      setTabSql(id, model.getValue());
      const pos = instance.getPosition();
      if (pos) {
        setTabCursorOffset(id, model.getOffsetAt(pos));
      }

      if (dryRunTimerRef.current !== null) {
        window.clearTimeout(dryRunTimerRef.current);
      }
      if (currentSettings.autoDryRun) {
        const delayMs = Math.max(
          200,
          Math.min(3000, currentSettings.dryRunDebounceMs || 600)
        );
        dryRunTimerRef.current = window.setTimeout(() => {
          const currentId = tabIdRef.current;
          if (currentId) {
            void useWorkspaceStore.getState().triggerDryRun(currentId);
          }
        }, delayMs);
      }

      if (schemaPrefetchTimerRef.current !== null) {
        window.clearTimeout(schemaPrefetchTimerRef.current);
      }
      schemaPrefetchTimerRef.current = window.setTimeout(() => {
        const currentModel = instance.getModel();
        if (currentModel && currentModel.getLanguageId() === BIGQUERY_LANGUAGE_ID) {
          triggerSchemaPrefetch(currentModel.getValue());
        }
      }, 450);
    });

    const selSub = instance.onDidChangeCursorSelection(syncCursorAndSelection);

    const handleInsertEvent = (e: Event) => {
      if (!isFocusedPaneRef.current) return;
      const text = (e as CustomEvent<string>).detail;
      if (!text) return;
      const selection = instance.getSelection();
      if (!selection) return;
      instance.executeEdits("explorer-insert", [
        {
          range: selection,
          text,
          forceMoveMarkers: true,
        },
      ]);
      const updatedModel = instance.getModel();
      if (updatedModel && updatedModel.getLanguageId() === BIGQUERY_LANGUAGE_ID) {
        triggerSchemaPrefetch(updatedModel.getValue());
      }
      instance.focus();
    };
    window.addEventListener("betterquery:insert-sql", handleInsertEvent);

    const handleInsertSnippetEvent = (e: Event) => {
      if (!isFocusedPaneRef.current) return;
      const detail = (
        e as CustomEvent<{ sql: string; replaceWord?: string | null }>
      ).detail;
      if (!detail || !detail.sql) return;

      const model = instance.getModel();
      if (!model) return;
      instance.focus();

      const currentSel = instance.getSelection();
      const pos = instance.getPosition();
      if (
        detail.replaceWord &&
        pos &&
        (!currentSel || currentSel.isEmpty())
      ) {
        const linePrefix = model.getValueInRange({
          startLineNumber: pos.lineNumber,
          startColumn: 1,
          endLineNumber: pos.lineNumber,
          endColumn: pos.column,
        });
        if (
          linePrefix.toLowerCase().endsWith(detail.replaceWord.toLowerCase())
        ) {
          const startCol = pos.column - detail.replaceWord.length;
          instance.executeEdits("betterquery-snippet-trigger", [
            {
              range: new monaco.Range(
                pos.lineNumber,
                startCol,
                pos.lineNumber,
                pos.column
              ),
              text: "",
              forceMoveMarkers: true,
            },
          ]);
        }
      }

      const prepared = prepareSnippetForInsertion(detail.sql);
      const controller = prepared.isSnippet
        ? (instance.getContribution("snippetController2") as {
            insert?: (template: string) => void;
          } | null)
        : null;

      if (prepared.isSnippet && controller?.insert) {
        controller.insert(prepared.text);
      } else {
        const sel = instance.getSelection();
        if (sel) {
          instance.executeEdits("betterquery-snippet", [
            {
              range: sel,
              text: prepared.text,
              forceMoveMarkers: true,
            },
          ]);
        }
      }

      if (model.getLanguageId() === BIGQUERY_LANGUAGE_ID) {
        triggerSchemaPrefetch(model.getValue());
      }
      instance.focus();
    };
    window.addEventListener(
      "betterquery:insert-snippet",
      handleInsertSnippetEvent
    );

    const handleRevealColumnEvent = (e: Event) => {
      if (!isFocusedPaneRef.current) return;
      const detail = (
        e as CustomEvent<{ columnName?: string; policyTag?: string }>
      ).detail;
      const colName = detail?.columnName?.trim();
      if (!colName) return;
      const model = instance.getModel();
      if (!model) return;

      const currentTab = useWorkspaceStore
        .getState()
        .tabs.find((t) => t.id === tabIdRef.current);
      const dryText = currentTab
        ? collectDryRunErrorText(currentTab.dryRunError, currentTab.dryRun)
        : null;
      const parsedIssues = parseRestrictedColumnErrors(
        [dryText ?? "", currentTab?.runError ?? ""].filter(Boolean)
      );
      const matchingIssues = parsedIssues.filter(
        (i) => i.columnName.toLowerCase() === colName.toLowerCase()
      );
      const targetIssues =
        matchingIssues.length > 0
          ? matchingIssues
          : [
              {
                policyTag: detail.policyTag ?? "Restricted",
                fullColumnRef: colName,
                tableRef: null,
                columnPath: colName,
                columnName: colName,
                topLevelColumn: colName,
                rawMessage: "",
              },
            ];

      const spans = findRestrictedColumnSpansInSql(
        model.getValue(),
        targetIssues
      );
      if (spans.length === 0) return;

      const curPos = instance.getPosition();
      let chosen = spans[0];
      if (curPos) {
        const afterCursor = spans.find(
          (s) =>
            s.startLineNumber > curPos.lineNumber ||
            (s.startLineNumber === curPos.lineNumber &&
              s.startColumn > curPos.column)
        );
        if (afterCursor) {
          chosen = afterCursor;
        }
      }

      const range = new monaco.Range(
        chosen.startLineNumber,
        chosen.startColumn,
        chosen.endLineNumber,
        chosen.endColumn
      );
      instance.setSelection(range);
      instance.revealRangeInCenter(range);
      instance.focus();
    };
    window.addEventListener("betterquery:reveal-column", handleRevealColumnEvent);

    const handleRevealPositionEvent = (e: Event) => {
      if (!isFocusedPaneRef.current) return;
      const detail = (e as CustomEvent<{ line?: number; column?: number }>)
        .detail;
      if (!detail || typeof detail.line !== "number") return;
      const model = instance.getModel();
      if (!model) return;

      const line = Math.max(1, Math.min(model.getLineCount(), detail.line));
      const maxCol = Math.max(1, model.getLineMaxColumn(line));
      const col = Math.max(1, Math.min(maxCol, detail.column ?? 1));
      instance.setPosition({ lineNumber: line, column: col });
      instance.revealPositionInCenter({ lineNumber: line, column: col });
      instance.focus();
    };
    window.addEventListener(
      "betterquery:reveal-position",
      handleRevealPositionEvent
    );

    const handleApplySqlEditEvent = (e: Event) => {
      const detail = (
        e as CustomEvent<{
          tabId?: string;
          sql?: string;
          target?: "full" | "selection" | "statement";
          replaceSpan?: {
            startOffset: number;
            endOffset: number;
            expectedText: string;
          } | null;
          statementSql?: string;
        }>
      ).detail;
      if (!detail || !detail.sql || detail.tabId !== tabIdRef.current) return;
      const model = getExistingTabModel(detail.tabId);
      if (!model) return;

      const currentVal = model.getValue();
      const sel =
        instance.getModel() === model ? instance.getSelection() : null;
      let targetRange = model.getFullModelRange();
      let replacementText = detail.sql;

      if (detail.target === "selection" && sel && !sel.isEmpty()) {
        targetRange = sel;
        replacementText = detail.sql;
      } else if (
        detail.target === "statement" &&
        detail.replaceSpan &&
        currentVal.slice(
          detail.replaceSpan.startOffset,
          detail.replaceSpan.endOffset
        ) === detail.replaceSpan.expectedText
      ) {
        const span = detail.replaceSpan;
        const startPos = model.getPositionAt(span.startOffset);
        const endPos = model.getPositionAt(span.endOffset);
        targetRange = new monaco.Range(
          startPos.lineNumber,
          startPos.column,
          endPos.lineNumber,
          endPos.column
        );
        const tailLen = currentVal.length - span.endOffset;
        replacementText = detail.sql.slice(
          span.startOffset,
          detail.sql.length - tailLen
        );
      }

      if (instance.getModel() === model) {
        instance.pushUndoStop();
        instance.executeEdits("betterquery-copilot-accept", [
          {
            range: targetRange,
            text: replacementText,
            forceMoveMarkers: true,
          },
        ]);
        instance.pushUndoStop();
        if (detail.target === "statement") {
          instance.revealRangeInCenter(targetRange);
        }
        instance.focus();
      } else {
        model.pushEditOperations(
          [],
          [
            {
              range: targetRange,
              text: replacementText,
            },
          ],
          () => null
        );
        setTabSql(detail.tabId, model.getValue());
      }

      if (model.getLanguageId() === BIGQUERY_LANGUAGE_ID) {
        triggerSchemaPrefetch(model.getValue());
      }
    };
    window.addEventListener(
      "betterquery:apply-sql-edit",
      handleApplySqlEditEvent
    );

    const handleInsertMarkdownNoteEvent = () => {
      if (!isFocusedPaneRef.current) return;
      insertOrWrapMarkdownNote(instance);
    };
    window.addEventListener(
      "betterquery:insert-markdown-note",
      handleInsertMarkdownNoteEvent
    );

    const clearDropHighlight = () => {
      dropDecorationsRef.current?.clear();
      setDropHintLabel(null);
    };

    const resolveDropPosition = (clientX: number, clientY: number): monaco.IPosition | null => {
      const model = instance.getModel();
      if (!model) return null;
      const target = instance.getTargetAtClientPoint(clientX, clientY);
      if (target?.position) {
        return target.position;
      }
      const pos = instance.getPosition();
      if (pos) return pos;
      return model.getFullModelRange().getEndPosition();
    };

    const handleDragOverOrEnter = (e: DragEvent) => {
      const payload = readBetterQueryDrag(e.dataTransfer);
      if (!isSqlInsertableDragPayload(payload)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = "copy";
      }
      const pos = resolveDropPosition(e.clientX, e.clientY);
      if (pos) {
        if (!dropDecorationsRef.current) {
          dropDecorationsRef.current = instance.createDecorationsCollection([]);
        }
        dropDecorationsRef.current.set([
          {
            range: new monaco.Range(
              pos.lineNumber,
              pos.column,
              pos.lineNumber,
              pos.column
            ),
            options: {
              className: "bq-drop-caret",
              stickiness:
                monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
            },
          },
        ]);
      }
      setDropHintLabel(payload.label);
    };

    const handleDragLeave = (e: DragEvent) => {
      if (e.relatedTarget instanceof Node && el.contains(e.relatedTarget)) {
        return;
      }
      clearDropHighlight();
    };

    const handleDrop = (e: DragEvent) => {
      const payload = readBetterQueryDrag(e.dataTransfer);
      if (!isSqlInsertableDragPayload(payload)) return;
      e.preventDefault();
      e.stopPropagation();

      const model = instance.getModel();
      const pos = resolveDropPosition(e.clientX, e.clientY);
      clearDropHighlight();
      clearActiveDragPayload();

      if (!model || !pos) return;
      const insertRange = new monaco.Range(
        pos.lineNumber,
        pos.column,
        pos.lineNumber,
        pos.column
      );
      const startOffset = model.getOffsetAt(pos);
      instance.pushUndoStop();
      instance.executeEdits("betterquery-drop", [
        {
          range: insertRange,
          text: payload.insertText,
          forceMoveMarkers: true,
        },
      ]);
      instance.pushUndoStop();
      const endPos = model.getPositionAt(startOffset + payload.insertText.length);
      instance.setPosition(endPos);
      if (model.getLanguageId() === BIGQUERY_LANGUAGE_ID) {
        triggerSchemaPrefetch(model.getValue());
      }
      if (!isFocusedPaneRef.current) {
        useWorkspaceStore.getState().focusPane(paneRef.current);
      }
      instance.focus();
    };

    const resolveCtrlObjectHit = (position: monaco.IPosition | null | undefined) => {
      const model = instance.getModel();
      if (!model || !position) return null;
      const lineText = model.getLineContent(position.lineNumber);
      const defaultProj = useAuthStore.getState().profile?.billingProjectId;
      return findSqlObjectReferenceAtColumn(
        lineText,
        position.column,
        defaultProj
      );
    };

    const resolveCtrlMdLinkHit = (
      position: monaco.IPosition | null | undefined
    ) => {
      const model = instance.getModel();
      if (
        !model ||
        !position ||
        model.getLanguageId() !== BIGQUERY_LANGUAGE_ID
      ) {
        return null;
      }
      return findMarkdownLinkAtPosition(
        model.getValue(),
        position.lineNumber,
        position.column
      );
    };

    const clearCtrlHover = () => {
      ctrlHoverDecorationsRef.current?.clear();
    };

    const mouseMoveSub = instance.onMouseMove((e) => {
      if (!(e.event.ctrlKey || e.event.metaKey) || !e.target.position) {
        clearCtrlHover();
        return;
      }
      const mdLink = resolveCtrlMdLinkHit(e.target.position);
      if (mdLink) {
        if (!ctrlHoverDecorationsRef.current) {
          ctrlHoverDecorationsRef.current =
            instance.createDecorationsCollection([]);
        }
        ctrlHoverDecorationsRef.current.set([
          {
            range: new monaco.Range(
              e.target.position.lineNumber,
              mdLink.startColumn,
              e.target.position.lineNumber,
              mdLink.endColumn
            ),
            options: { inlineClassName: "bq-ctrl-link" },
          },
        ]);
        return;
      }
      const hit = resolveCtrlObjectHit(e.target.position);
      if (!hit) {
        clearCtrlHover();
        return;
      }
      if (!ctrlHoverDecorationsRef.current) {
        ctrlHoverDecorationsRef.current = instance.createDecorationsCollection([]);
      }
      ctrlHoverDecorationsRef.current.set([
        {
          range: new monaco.Range(
            e.target.position.lineNumber,
            hit.startColumn,
            e.target.position.lineNumber,
            hit.endColumn
          ),
          options: {
            inlineClassName: "bq-ctrl-link",
          },
        },
      ]);
    });

    const mouseLeaveSub = instance.onMouseLeave(clearCtrlHover);

    const mouseDownSub = instance.onMouseDown((e) => {
      if (
        !(e.event.ctrlKey || e.event.metaKey) ||
        !e.event.leftButton ||
        !e.target.position
      ) {
        return;
      }
      const mdLink = resolveCtrlMdLinkHit(e.target.position);
      if (mdLink) {
        e.event.preventDefault();
        e.event.stopPropagation();
        clearCtrlHover();
        void openUrl(mdLink.href).catch(() => {
          window.open(mdLink.href, "_blank", "noopener,noreferrer");
        });
        return;
      }
      const hit = resolveCtrlObjectHit(e.target.position);
      if (!hit) return;
      e.event.preventDefault();
      e.event.stopPropagation();
      clearCtrlHover();
      void useExplorerStore.getState().openObjectInspector({
        projectId: hit.projectId,
        datasetId: hit.datasetId,
        resourceName: hit.resourceName,
      });
    });

    const handleCtrlKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Control" || e.key === "Meta") {
        clearCtrlHover();
      }
    };
    window.addEventListener("keyup", handleCtrlKeyUp);

    const handleCtrlWheel = (e: WheelEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.deltaY !== 0) {
        e.preventDefault();
        e.stopPropagation();
        void useSettingsStore
          .getState()
          .adjustEditorFontSize(e.deltaY < 0 ? 1 : -1);
      }
    };

    el.addEventListener("wheel", handleCtrlWheel, { passive: false });
    el.addEventListener("dragenter", handleDragOverOrEnter, true);
    el.addEventListener("dragover", handleDragOverOrEnter, true);
    el.addEventListener("dragleave", handleDragLeave, true);
    el.addEventListener("drop", handleDrop, true);
    window.addEventListener("dragend", clearDropHighlight);

    return () => {
      window.removeEventListener("betterquery:insert-sql", handleInsertEvent);
      window.removeEventListener(
        "betterquery:insert-snippet",
        handleInsertSnippetEvent
      );
      window.removeEventListener(
        "betterquery:reveal-column",
        handleRevealColumnEvent
      );
      window.removeEventListener(
        "betterquery:reveal-position",
        handleRevealPositionEvent
      );
      window.removeEventListener(
        "betterquery:apply-sql-edit",
        handleApplySqlEditEvent
      );
      window.removeEventListener(
        "betterquery:insert-markdown-note",
        handleInsertMarkdownNoteEvent
      );
      window.removeEventListener("keyup", handleCtrlKeyUp);
      el.removeEventListener("wheel", handleCtrlWheel);
      el.removeEventListener("dragenter", handleDragOverOrEnter, true);
      el.removeEventListener("dragover", handleDragOverOrEnter, true);
      el.removeEventListener("dragleave", handleDragLeave, true);
      el.removeEventListener("drop", handleDrop, true);
      window.removeEventListener("dragend", clearDropHighlight);
      dropDecorationsRef.current?.clear();
      dropDecorationsRef.current = null;
      ctrlHoverDecorationsRef.current?.clear();
      ctrlHoverDecorationsRef.current = null;
      restrictedDecorationsRef.current?.clear();
      restrictedDecorationsRef.current = null;
      if (dryRunTimerRef.current !== null) {
        window.clearTimeout(dryRunTimerRef.current);
      }
      if (schemaPrefetchTimerRef.current !== null) {
        window.clearTimeout(schemaPrefetchTimerRef.current);
      }
      setEditorHiddenAreas(instance, [], "betterquery-sql-markdown");
      const closingId = attachedTabIdRef.current || tabIdRef.current;
      if (closingId && instance.getModel()) {
        saveTabViewState(closingId, instance.saveViewState());
      }
      instance.setModel(null);
      focusSub.dispose();
      mouseMoveSub.dispose();
      mouseLeaveSub.dispose();
      mouseDownSub.dispose();
      contentSub.dispose();
      selSub.dispose();
      instance.dispose();
      editorRef.current = null;
      setEditorInstance(null);
    };
  }, [setTabCursorOffset, setTabSelection, setTabSql]);

  // Swap per-tab shared ITextModel & dispose closed tab models
  useEffect(() => {
    const instance = editorRef.current;
    if (!instance) return;

    disposeClosedTabModels(new Set(tabs.map((t) => t.id)));

    if (!activeTab) {
      if (attachedTabIdRef.current && instance.getModel()) {
        setEditorHiddenAreas(instance, [], "betterquery-sql-markdown");
        saveTabViewState(attachedTabIdRef.current, instance.saveViewState());
      }
      attachedTabIdRef.current = "";
      instance.setModel(null);
      return;
    }

    const prevAttachedId = attachedTabIdRef.current;
    if (prevAttachedId && prevAttachedId !== activeTab.id && instance.getModel()) {
      setEditorHiddenAreas(instance, [], "betterquery-sql-markdown");
      saveTabViewState(prevAttachedId, instance.saveViewState());
    }

    const langId = languageIdForFilename(activeTab.filePath ?? activeTab.title);
    const model = getOrCreateTabModel(
      activeTab.id,
      activeTab.sql,
      langId || BIGQUERY_LANGUAGE_ID
    );
    registerCopilotModelTab(model, activeTab.id);

    if (instance.getModel() !== model) {
      instance.setModel(model);
      attachedTabIdRef.current = activeTab.id;
      const savedView = getTabViewState(activeTab.id);
      if (savedView) {
        instance.restoreViewState(savedView);
      }
      const pos = instance.getPosition();
      if (pos) {
        setTabCursorOffset(activeTab.id, model.getOffsetAt(pos));
      }
      if (model.getLanguageId() === BIGQUERY_LANGUAGE_ID) {
        triggerSchemaPrefetch(model.getValue());
      }
      prewarmCopilotTabDocument(activeTab.id, activeTab.filePath, model);
      if (isFocusedPaneRef.current) {
        instance.focus();
      }
    }
  }, [activeTab, tabs, setTabCursorOffset]);

  // Trigger dry run on focused tab switch or billing project change
  useEffect(() => {
    if (
      isFocusedPane &&
      tabId &&
      profile?.billingProjectId?.trim() &&
      settings.autoDryRun
    ) {
      void triggerDryRun(tabId);
    }
  }, [isFocusedPane, tabId, profile?.billingProjectId, settings.autoDryRun, triggerDryRun]);

  // Apply live Monaco editor preferences whenever settings change
  useEffect(() => {
    const instance = editorRef.current;
    if (!instance) return;
    const fontSize = clampEditorFontSize(settings.editorFontSize);
    instance.updateOptions({
      fontSize,
      lineHeight: Math.round(fontSize * 1.55),
      minimap: { enabled: settings.editorShowMinimap },
      wordWrap: settings.editorWordWrap ? "on" : "off",
      fontLigatures: settings.editorFontLigatures,
      suggestOnTriggerCharacters: settings.editorAutocomplete,
      quickSuggestions: settings.editorAutocomplete,
      quickSuggestionsDelay: resolveQuickSuggestionsDelayMs(
        settings.autocompleteDebounceMs
      ),
    });
    const model = instance.getModel();
    if (model) {
      model.updateOptions({ tabSize: settings.editorTabSize || 2 });
    }
  }, [
    settings.editorFontSize,
    settings.editorShowMinimap,
    settings.editorWordWrap,
    settings.editorFontLigatures,
    settings.editorAutocomplete,
    settings.autocompleteDebounceMs,
    settings.editorTabSize,
    tabId,
  ]);

  // Sync Monaco theme with Dark / Dark Modern / Light / System setting
  useEffect(() => {
    monaco.editor.setTheme(monacoThemeForEffectiveTheme(effectiveTheme));
  }, [effectiveTheme]);

  // Apply dry-run inline red squiggles & restricted-column highlights to active tab's model
  useEffect(() => {
    const instance = editorRef.current;
    if (!activeTab) {
      restrictedDecorationsRef.current?.clear();
      return;
    }
    const model = getExistingTabModel(activeTab.id);
    if (!model) {
      restrictedDecorationsRef.current?.clear();
      return;
    }

    const runRestricted =
      activeTab.runError &&
      parseRestrictedColumnErrors(activeTab.runError).length > 0
        ? [
            {
              line: null,
              column: null,
              message: activeTab.runError,
              reason: "accessDenied",
            },
          ]
        : [];

    const effectiveDiagnostics =
      activeTab.dryRun && !activeTab.dryRun.valid
        ? activeTab.dryRun.diagnostics
        : activeTab.dryRunStatus === "error" && activeTab.dryRunError
          ? [
              {
                line: null,
                column: null,
                message: activeTab.dryRunError,
                reason: "dryRunError",
              },
            ]
          : [];

    const combinedDiagnostics = [...effectiveDiagnostics, ...runRestricted];

    if (combinedDiagnostics.length === 0) {
      monaco.editor.setModelMarkers(model, "betterquery-dry-run", []);
    } else {
      const markers = mapDiagnosticsToMonacoMarkers(
        combinedDiagnostics,
        (line) => model.getLineContent(line),
        model.getLineCount()
      );
      monaco.editor.setModelMarkers(model, "betterquery-dry-run", markers);
    }

    if (instance && instance.getModel() === model) {
      const restrictedSpans = collectRestrictedColumnSpansForTab(
        model.getValue(),
        activeTab.dryRun,
        activeTab.dryRunError,
        activeTab.runError
      );
      if (restrictedSpans.length === 0) {
        restrictedDecorationsRef.current?.clear();
      } else {
        if (!restrictedDecorationsRef.current) {
          restrictedDecorationsRef.current = instance.createDecorationsCollection(
            []
          );
        }
        restrictedDecorationsRef.current.set(
          restrictedSpans.map((span) => ({
            range: new monaco.Range(
              span.startLineNumber,
              span.startColumn,
              span.endLineNumber,
              span.endColumn
            ),
            options: {
              inlineClassName: "bq-restricted-col",
              overviewRuler: {
                color: "#f43f5e",
                position: monaco.editor.OverviewRulerLane.Right,
              },
              hoverMessage: {
                value: span.matchedViaWildcard
                  ? `**Restricted column via wildcard:** \`${span.issue.columnPath}\`\nPolicy tag: \`${span.issue.policyTag}\``
                  : `**Restricted column:** \`${span.issue.fullColumnRef}\`\nPolicy tag: \`${span.issue.policyTag}\``,
              },
            },
          }))
        );
      }
    }
  }, [activeTab]);

  const handleEditorContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();

    const instance = editorRef.current;
    const model = instance?.getModel();
    const tabId = tabIdRef.current;
    const currentTab = useWorkspaceStore
      .getState()
      .tabs.find((t) => t.id === tabId);
    if (!instance || !model || !currentTab) return;

    let sel = instance.getSelection();
    const target = instance.getTargetAtClientPoint(e.clientX, e.clientY);
    if (
      target?.position &&
      (!sel || sel.isEmpty() || !sel.containsPosition(target.position))
    ) {
      instance.setPosition(target.position);
      sel = instance.getSelection();
      setTabCursorOffset(tabId, model.getOffsetAt(target.position));
      setTabSelection(tabId, "");
    }

    const hasSelection = Boolean(sel && !sel.isEmpty());
    const refPos = target?.position ?? sel?.getStartPosition();
    const fullSql = model.getValue();
    const billingProjectId = useAuthStore.getState().profile?.billingProjectId;
    const refHit = refPos
      ? findSqlObjectReferenceAtColumn(
          model.getLineContent(refPos.lineNumber),
          refPos.column,
          billingProjectId
        )
      : null;
    const wildcardTarget = refPos
      ? findExpandableWildcardAtOffset(
          fullSql,
          model.getOffsetAt(refPos),
          billingProjectId,
          hasSelection && sel
            ? {
                startOffset: model.getOffsetAt(sel.getStartPosition()),
                endOffset: model.getOffsetAt(sel.getEndPosition()),
              }
            : null
        )
      : null;
    const hasSql = fullSql.trim().length > 0;
    const stmtCount = splitBigQueryStatements(fullSql).length;
    const runLabel = hasSelection
      ? "Run Selection"
      : stmtCount > 1
        ? "Run Statement Under Cursor"
        : "Run Query";
    const showToast = useToastStore.getState().showToast;

    const copilotSettings = useSettingsStore.getState().settings;
    const copilotState = useCopilotStore.getState();
    const copilotReady =
      copilotSettings.copilotEnabled &&
      copilotState.status?.authStatus === "OK";
    const activeTabError =
      currentTab.runError ??
      currentTab.dryRunError ??
      (currentTab.dryRun && !currentTab.dryRun.valid
        ? currentTab.dryRun.diagnostics.map((d) => d.message).join("\n")
        : null);

    const items: ContextMenuItem[] = [
        ...(copilotReady
          ? [
              {
                kind: "action" as const,
                id: "ed-copilot-menu",
                label: "Copilot",
                icon: <Sparkles className="h-3.5 w-3.5 text-sky-400" />,
                children: [
                  {
                    kind: "action" as const,
                    id: "ed-copilot-explain",
                    label: hasSelection ? "Explain Selection" : "Explain Query",
                    onSelect: () => {
                      void useCopilotStore
                        .getState()
                        .askCopilotPreset(
                          tabId,
                          hasSelection
                            ? "Explain what the highlighted SQL selection does in clear steps."
                            : "Explain what this BigQuery SQL script does in clear steps.",
                          { selectionOnly: hasSelection }
                        );
                    },
                  },
                  {
                    kind: "action" as const,
                    id: "ed-copilot-optimize",
                    label: "Optimize for BigQuery Cost",
                    onSelect: () => {
                      void useCopilotStore
                        .getState()
                        .askCopilotPreset(
                          tabId,
                          "Optimize this BigQuery query to reduce bytes scanned and improve performance using partition/cluster filters and column pruning where applicable."
                        );
                    },
                  },
                  {
                    kind: "action" as const,
                    id: "ed-copilot-comments",
                    label: "Add SQL Comments",
                    onSelect: () => {
                      void useCopilotStore
                        .getState()
                        .askCopilotPreset(
                          tabId,
                          "Add concise, helpful SQL comments explaining each CTE or major clause without changing query semantics.",
                          { selectionOnly: hasSelection }
                        );
                    },
                  },
                  ...(activeTabError
                    ? [
                        {
                          kind: "separator" as const,
                          id: "sep-ed-copilot-fix",
                        },
                        {
                          kind: "action" as const,
                          id: "ed-copilot-fix-error",
                          label: "Fix Current Error",
                          onSelect: () => {
                            void useCopilotStore
                              .getState()
                              .askCopilotPreset(
                                tabId,
                                "Diagnose and fix the current BigQuery error in this script.",
                                {
                                  overrideError: activeTabError,
                                  forceIncludeError: true,
                                }
                              );
                          },
                        },
                      ]
                    : []),
                ],
              },
              { kind: "separator" as const, id: "sep-ed-copilot" },
            ]
          : []),
        ...(refHit
          ? [
              {
                kind: "action" as const,
                id: "ed-inspect-object",
                label: `Inspect ${refHit.resourceName}`,
                icon: <TableProperties className="h-3.5 w-3.5 text-sky-400" />,
                shortcut: "Ctrl+Click",
                onSelect: () =>
                  useExplorerStore.getState().openObjectInspector({
                    projectId: refHit.projectId,
                    datasetId: refHit.datasetId,
                    resourceName: refHit.resourceName,
                  }),
              },
            ]
          : []),
        ...(wildcardTarget
          ? [
              {
                kind: "action" as const,
                id: "ed-expand-wildcard",
                label: wildcardTarget.label,
                icon: <Columns3 className="h-3.5 w-3.5 text-emerald-400" />,
                onSelect: () => {
                  void expandWildcardInEditor(instance, wildcardTarget);
                },
              },
            ]
          : []),
        ...(refHit || wildcardTarget
          ? [{ kind: "separator" as const, id: "sep-ed-context" }]
          : []),
        {
          kind: "action",
          id: "ed-run",
          label: runLabel,
          icon: <Play className="h-3.5 w-3.5 text-sky-400" />,
          shortcut: "Ctrl+Enter",
          disabled: currentTab.running || !hasSql,
          onSelect: () => useWorkspaceStore.getState().executeQuery(tabId, "current"),
        },
        ...(stmtCount > 1 || hasSelection
          ? [
              {
                kind: "action" as const,
                id: "ed-run-all",
                label: `Run Entire Script (${stmtCount})`,
                icon: <Play className="h-3.5 w-3.5 text-zinc-400" />,
                shortcut: "Ctrl+Shift+Enter",
                disabled: currentTab.running || !hasSql,
                onSelect: () =>
                  useWorkspaceStore.getState().executeQuery(tabId, "all"),
              },
            ]
          : []),
        ...(currentTab.running
          ? [
              {
                kind: "action" as const,
                id: "ed-cancel",
                label: "Cancel Query",
                danger: true,
                icon: <Square className="h-3.5 w-3.5" />,
                onSelect: () => useWorkspaceStore.getState().cancelQuery(tabId),
              },
            ]
          : []),
        {
          kind: "action",
          id: "ed-dry-run",
          label: "Dry Run Estimate",
          icon: <Sparkles className="h-3.5 w-3.5 text-amber-400" />,
          shortcut: "Ctrl+Shift+D",
          disabled: !hasSql,
          onSelect: () => useWorkspaceStore.getState().triggerDryRun(tabId),
        },
        {
          kind: "action",
          id: "ed-open-eda",
          label: hasSelection
            ? "Explore Selection (EDA)"
            : "Explore Query Output (EDA)",
          icon: <BarChart3 className="h-3.5 w-3.5 text-sky-400" />,
          disabled: !hasSql,
          onSelect: () => {
            const ws = useWorkspaceStore.getState();
            const selText =
              hasSelection && sel ? model.getValueInRange(sel) : fullSql;
            const loc =
              ws.sessionLocked && ws.sessionLocation
                ? ws.sessionLocation
                : currentTab.location;
            void useEdaStore.getState().openForSql({
              sql: selText,
              location: loc,
              sessionId: currentTab.sessionEnabled
                ? currentTab.sessionId
                : null,
              queryParameters: currentTab.queryParameters,
              label: currentTab.title,
            });
          },
        },
        { kind: "separator", id: "sep-ed-run" },
        {
          kind: "action",
          id: "ed-format",
          label: hasSelection ? "Format Selection" : "Format Query",
          icon: <Wand2 className="h-3.5 w-3.5 text-violet-400" />,
          shortcut: "Ctrl+Shift+F",
          disabled: !hasSql,
          onSelect: () => {
            const activeModel = instance.getModel();
            if (!activeModel) return;
            const fmtOpts = formatterOptionsFromSettings(
              useSettingsStore.getState().settings
            );
            const currentSel = instance.getSelection();
            if (currentSel && !currentSel.isEmpty()) {
              const formatted = formatBigQuerySql(
                activeModel.getValueInRange(currentSel),
                fmtOpts
              );
              if (formatted) {
                instance.executeEdits("betterquery-format-sel", [
                  { range: currentSel, text: formatted, forceMoveMarkers: true },
                ]);
              }
            } else {
              const formatted = formatBigQuerySql(
                activeModel.getValue(),
                fmtOpts
              );
              if (formatted && formatted !== activeModel.getValue()) {
                instance.executeEdits("betterquery-format", [
                  {
                    range: activeModel.getFullModelRange(),
                    text: formatted,
                    forceMoveMarkers: true,
                  },
                ]);
              }
            }
          },
        },
        {
          kind: "action",
          id: "ed-insert-md-note",
          label: hasSelection
            ? "Wrap Selection as Markdown Note"
            : "Insert Markdown Note",
          icon: <BookOpen className="h-3.5 w-3.5 text-sky-400" />,
          shortcut: "Ctrl+Shift+M",
          onSelect: () => {
            insertOrWrapMarkdownNote(instance);
          },
        },
        {
          kind: "action",
          id: "ed-export-from-query",
          label: "Export from Query",
          icon: <Download className="h-3.5 w-3.5 text-emerald-400" />,
          disabled: currentTab.running || !hasSql,
          children: [
            {
              kind: "action",
              id: "ed-export-csv",
              label: "Export to CSV...",
              icon: <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-400" />,
              onSelect: () => runAndExportQuery(tabId, "csv", "current"),
            },
            {
              kind: "action",
              id: "ed-export-json",
              label: "Export to JSON...",
              icon: <FileJson className="h-3.5 w-3.5 text-amber-400" />,
              onSelect: () => runAndExportQuery(tabId, "json", "current"),
            },
            {
              kind: "action",
              id: "ed-export-ndjson",
              label: "Export to NDJSON...",
              icon: <Download className="h-3.5 w-3.5 text-sky-400" />,
              onSelect: () => runAndExportQuery(tabId, "ndjson", "current"),
            },
          ],
        },
        { kind: "separator", id: "sep-ed-clip" },
        {
          kind: "action",
          id: "ed-cut",
          label: "Cut",
          icon: <Scissors className="h-3.5 w-3.5 text-zinc-400" />,
          shortcut: "Ctrl+X",
          disabled: !hasSelection,
          onSelect: async () => {
            const currentSel = instance.getSelection();
            if (!currentSel || currentSel.isEmpty()) return;
            await navigator.clipboard.writeText(model.getValueInRange(currentSel));
            instance.executeEdits("betterquery-cut", [
              { range: currentSel, text: "", forceMoveMarkers: true },
            ]);
            instance.focus();
          },
        },
        {
          kind: "action",
          id: "ed-copy",
          label: "Copy",
          icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
          shortcut: "Ctrl+C",
          disabled: !hasSelection,
          onSelect: async () => {
            const currentSel = instance.getSelection();
            if (!currentSel || currentSel.isEmpty()) return;
            await navigator.clipboard.writeText(model.getValueInRange(currentSel));
          },
        },
        {
          kind: "action",
          id: "ed-copy-all",
          label: "Copy Full Query",
          icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
          disabled: !hasSql,
          onSelect: async () => {
            await navigator.clipboard.writeText(model.getValue());
            showToast("Copied full query", "success");
          },
        },
        {
          kind: "action",
          id: "ed-paste",
          label: "Paste",
          icon: <Clipboard className="h-3.5 w-3.5 text-zinc-400" />,
          shortcut: "Ctrl+V",
          onSelect: async () => {
            try {
              const clip = await navigator.clipboard.readText();
              const currentSel = instance.getSelection();
              if (currentSel) {
                instance.executeEdits("betterquery-paste", [
                  { range: currentSel, text: clip, forceMoveMarkers: true },
                ]);
                instance.focus();
              }
            } catch {
              instance.focus();
              instance.trigger(
                "context-menu",
                "editor.action.clipboardPasteAction",
                null
              );
            }
          },
        },
        {
          kind: "action",
          id: "ed-select-all",
          label: "Select All",
          shortcut: "Ctrl+A",
          onSelect: () => {
            instance.setSelection(model.getFullModelRange());
            instance.focus();
          },
        },
        {
          kind: "action",
          id: "ed-save-fav",
          label: hasSelection
            ? "Save Selection to Favourites..."
            : "Save Query to Favourites...",
          icon: <Star className="h-3.5 w-3.5 text-amber-400" />,
          disabled: !hasSql,
          onSelect: () => {
            const currentSel = instance.getSelection();
            const textToSave =
              currentSel && !currentSel.isEmpty()
                ? model.getValueInRange(currentSel)
                : model.getValue();
            openSaveQueryFavouriteModal(textToSave, currentTab.title);
          },
        },
        { kind: "separator", id: "sep-ed-file" },
        {
          kind: "action",
          id: "ed-save",
          label: "Save Script",
          icon: <Save className="h-3.5 w-3.5 text-zinc-400" />,
          shortcut: "Ctrl+S",
          onSelect: async () => {
            const root = useFilesStore.getState().rootPath;
            const saved = await useWorkspaceStore.getState().saveTab(tabId, root);
            if (saved && root) void useFilesStore.getState().refreshAllOpenDirs();
          },
        },
        {
          kind: "action",
          id: "ed-save-as",
          label: "Save Script As...",
          icon: <SaveAll className="h-3.5 w-3.5 text-zinc-400" />,
          shortcut: "Ctrl+Shift+S",
          onSelect: async () => {
            const root = useFilesStore.getState().rootPath;
            const saved = await useWorkspaceStore
              .getState()
              .saveTabAs(tabId, root);
            if (saved && root) void useFilesStore.getState().refreshAllOpenDirs();
          },
        },
        {
          kind: "action",
          id: "ed-cmd-palette",
          label: "Command Palette...",
          icon: <Command className="h-3.5 w-3.5 text-zinc-400" />,
          shortcut: "F1",
          onSelect: () => {
            instance.focus();
            instance.trigger("context-menu", "editor.action.quickCommand", null);
          },
        },
      ];

    setContextMenu({ x: e.clientX, y: e.clientY, items });
  };

  return (
    <div
      onMouseDown={() => {
        if (!isFocusedPane) {
          focusPane(pane);
        }
      }}
      onContextMenu={handleEditorContextMenu}
      className="relative h-full w-full"
    >
      <div ref={containerRef} className="h-full w-full" />
      {markdownRenderEnabled && (
        <SqlMarkdownLiveBlocks
          editor={editorInstance}
          activeTabId={tabId}
          fontSize={clampEditorFontSize(settings.editorFontSize)}
        />
      )}
      {dropHintLabel && (
        <div className="pointer-events-none absolute top-2 right-3 z-20 rounded-md border border-sky-500/50 bg-zinc-950/90 px-2.5 py-1 text-[11px] font-medium text-sky-200 shadow-lg backdrop-blur-xs">
          Drop to insert:{" "}
          <span className="font-mono-code text-sky-300">{dropHintLabel}</span>
        </div>
      )}
      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </div>
  );
}
