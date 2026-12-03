import {
  Clipboard,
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
  Wand2,
} from "lucide-react";
import * as monaco from "monaco-editor";
import { useEffect, useRef, useState } from "react";
import { registerBigQueryCompletionProvider } from "../../lib/bq-autocomplete";
import { AUTO_CAP_TRIGGERS, findAutoCapitalizeEdit } from "../../lib/bq-auto-capitalize";
import { mapDiagnosticsToMonacoMarkers } from "../../lib/bq-diagnostics";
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
import { openSaveQueryFavouriteModal } from "../explorer/SaveQueryFavouriteModal";
import { runAndExportQuery } from "../../lib/result-export";
import { useAuthStore } from "../../store/useAuthStore";
import { useFilesStore } from "../../store/useFilesStore";
import {
  formatterOptionsFromSettings,
  useSettingsStore,
} from "../../store/useSettingsStore";
import { useToastStore } from "../../store/useToastStore";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { ContextMenu, type ContextMenuItem, type ContextMenuState } from "../ui/ContextMenu";

export interface SqlEditorProps {
  tabId: string;
  pane: EditorPane;
  isFocusedPane: boolean;
}

export function SqlEditor({ tabId, pane, isFocusedPane }: SqlEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const dryRunTimerRef = useRef<number | null>(null);
  const tabIdRef = useRef<string>(tabId);
  const attachedTabIdRef = useRef<string>("");
  const paneRef = useRef<EditorPane>(pane);
  const isFocusedPaneRef = useRef<boolean>(isFocusedPane);
  const isAutoCapitalizingRef = useRef(false);
  const dropDecorationsRef =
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

    const initialSettingsState = useSettingsStore.getState();
    const initialSettings = initialSettingsState.settings;
    const initialFontSize = Math.max(10, Math.min(24, initialSettings.editorFontSize || 13.5));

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
    });
    editorRef.current = instance;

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
      instance.focus();
    };
    window.addEventListener("betterquery:insert-sql", handleInsertEvent);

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
      if (!isFocusedPaneRef.current) {
        useWorkspaceStore.getState().focusPane(paneRef.current);
      }
      instance.focus();
    };

    el.addEventListener("dragenter", handleDragOverOrEnter, true);
    el.addEventListener("dragover", handleDragOverOrEnter, true);
    el.addEventListener("dragleave", handleDragLeave, true);
    el.addEventListener("drop", handleDrop, true);
    window.addEventListener("dragend", clearDropHighlight);

    return () => {
      window.removeEventListener("betterquery:insert-sql", handleInsertEvent);
      el.removeEventListener("dragenter", handleDragOverOrEnter, true);
      el.removeEventListener("dragover", handleDragOverOrEnter, true);
      el.removeEventListener("dragleave", handleDragLeave, true);
      el.removeEventListener("drop", handleDrop, true);
      window.removeEventListener("dragend", clearDropHighlight);
      dropDecorationsRef.current?.clear();
      dropDecorationsRef.current = null;
      if (dryRunTimerRef.current !== null) {
        window.clearTimeout(dryRunTimerRef.current);
      }
      const closingId = attachedTabIdRef.current || tabIdRef.current;
      if (closingId && instance.getModel()) {
        saveTabViewState(closingId, instance.saveViewState());
      }
      instance.setModel(null);
      focusSub.dispose();
      contentSub.dispose();
      selSub.dispose();
      instance.dispose();
      editorRef.current = null;
    };
  }, [setTabCursorOffset, setTabSelection, setTabSql]);

  // Swap per-tab shared ITextModel & dispose closed tab models
  useEffect(() => {
    const instance = editorRef.current;
    if (!instance) return;

    disposeClosedTabModels(new Set(tabs.map((t) => t.id)));

    if (!activeTab) {
      if (attachedTabIdRef.current && instance.getModel()) {
        saveTabViewState(attachedTabIdRef.current, instance.saveViewState());
      }
      attachedTabIdRef.current = "";
      instance.setModel(null);
      return;
    }

    const prevAttachedId = attachedTabIdRef.current;
    if (prevAttachedId && prevAttachedId !== activeTab.id && instance.getModel()) {
      saveTabViewState(prevAttachedId, instance.saveViewState());
    }

    const langId = languageIdForFilename(activeTab.filePath ?? activeTab.title);
    const model = getOrCreateTabModel(
      activeTab.id,
      activeTab.sql,
      langId || BIGQUERY_LANGUAGE_ID
    );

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
    const fontSize = Math.max(10, Math.min(24, settings.editorFontSize || 13.5));
    instance.updateOptions({
      fontSize,
      lineHeight: Math.round(fontSize * 1.55),
      minimap: { enabled: settings.editorShowMinimap },
      wordWrap: settings.editorWordWrap ? "on" : "off",
      fontLigatures: settings.editorFontLigatures,
      suggestOnTriggerCharacters: settings.editorAutocomplete,
      quickSuggestions: settings.editorAutocomplete,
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
    settings.editorTabSize,
    tabId,
  ]);

  // Sync Monaco theme with Dark / Dark Modern / Light / System setting
  useEffect(() => {
    monaco.editor.setTheme(monacoThemeForEffectiveTheme(effectiveTheme));
  }, [effectiveTheme]);

  // Apply dry-run inline red squiggles to active tab's model
  useEffect(() => {
    if (!activeTab) return;
    const model = getExistingTabModel(activeTab.id);
    if (!model) return;

    if (!activeTab.dryRun || activeTab.dryRun.valid) {
      monaco.editor.setModelMarkers(model, "betterquery-dry-run", []);
      return;
    }

    const markers = mapDiagnosticsToMonacoMarkers(
      activeTab.dryRun.diagnostics,
      (line) => model.getLineContent(line),
      model.getLineCount()
    );
    monaco.editor.setModelMarkers(model, "betterquery-dry-run", markers);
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
    const fullSql = model.getValue();
    const hasSql = fullSql.trim().length > 0;
    const stmtCount = splitBigQueryStatements(fullSql).length;
    const runLabel = hasSelection
      ? "Run Selection"
      : stmtCount > 1
        ? "Run Statement Under Cursor"
        : "Run Query";
    const showToast = useToastStore.getState().showToast;

    const items: ContextMenuItem[] = [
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
