import * as monaco from "monaco-editor";
import { useEffect, useRef } from "react";
import { registerBigQueryCompletionProvider } from "../../lib/bq-autocomplete";
import { mapDiagnosticsToMonacoMarkers } from "../../lib/bq-diagnostics";
import { formatBigQuerySql } from "../../lib/bq-sql-formatter";
import {
  BETTERQUERY_DARK_THEME,
  BETTERQUERY_LIGHT_THEME,
  BIGQUERY_LANGUAGE_ID,
  ensureMonacoBigQuerySetup,
} from "../../lib/bq-sql-language";
import { languageIdForFilename } from "../../lib/path-utils";
import { useAuthStore } from "../../store/useAuthStore";
import { useFilesStore } from "../../store/useFilesStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";

interface ModelEntry {
  model: monaco.editor.ITextModel;
  viewState: monaco.editor.ICodeEditorViewState | null;
}

export function SqlEditor() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const modelsRef = useRef<Map<string, ModelEntry>>(new Map());
  const dryRunTimerRef = useRef<number | null>(null);
  const activeTabIdRef = useRef<string>("");

  const {
    tabs,
    activeTabId,
    setTabSql,
    setTabSelection,
    setTabCursorOffset,
    triggerDryRun,
  } = useWorkspaceStore();
  const { profile } = useAuthStore();
  const { effectiveTheme } = useSettingsStore();

  const activeTab = tabs.find((t) => t.id === activeTabId);
  activeTabIdRef.current = activeTabId;

  // Mount Monaco editor once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    ensureMonacoBigQuerySetup();
    registerBigQueryCompletionProvider();

    const instance = monaco.editor.create(el, {
      model: null,
      theme: BETTERQUERY_DARK_THEME,
      automaticLayout: true,
      minimap: { enabled: false },
      fontSize: 13.5,
      lineHeight: 21,
      fontFamily: '"Cascadia Code", "JetBrains Mono", Consolas, monospace',
      fontLigatures: true,
      scrollBeyondLastLine: false,
      tabSize: 2,
      renderLineHighlight: "line",
      padding: { top: 10, bottom: 10 },
      suggestOnTriggerCharacters: true,
      quickSuggestions: true,
    });
    editorRef.current = instance;

    const syncCursorAndSelection = () => {
      const id = activeTabIdRef.current;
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
        const id = activeTabIdRef.current;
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
        const id = activeTabIdRef.current;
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
        const id = activeTabIdRef.current;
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
        const formatted = formatBigQuerySql(model.getValue());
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
        const id = activeTabIdRef.current;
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
        const id = activeTabIdRef.current;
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

    const contentSub = instance.onDidChangeModelContent(() => {
      const id = activeTabIdRef.current;
      const model = instance.getModel();
      if (!id || !model) return;
      setTabSql(id, model.getValue());
      const pos = instance.getPosition();
      if (pos) {
        setTabCursorOffset(id, model.getOffsetAt(pos));
      }

      if (dryRunTimerRef.current !== null) {
        window.clearTimeout(dryRunTimerRef.current);
      }
      dryRunTimerRef.current = window.setTimeout(() => {
        const currentId = activeTabIdRef.current;
        if (currentId) {
          void useWorkspaceStore.getState().triggerDryRun(currentId);
        }
      }, 600);
    });

    const selSub = instance.onDidChangeCursorSelection(syncCursorAndSelection);

    const handleInsertEvent = (e: Event) => {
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

    const modelsMap = modelsRef.current;
    return () => {
      window.removeEventListener("betterquery:insert-sql", handleInsertEvent);
      if (dryRunTimerRef.current !== null) {
        window.clearTimeout(dryRunTimerRef.current);
      }
      contentSub.dispose();
      selSub.dispose();
      instance.dispose();
      for (const entry of modelsMap.values()) {
        entry.model.dispose();
      }
      modelsMap.clear();
      editorRef.current = null;
    };
  }, [setTabCursorOffset, setTabSelection, setTabSql]);

  // Swap per-tab ITextModel & dispose closed tab models
  useEffect(() => {
    const instance = editorRef.current;
    if (!instance || !activeTab) return;

    const currentModel = instance.getModel();
    if (currentModel) {
      for (const [id, entry] of modelsRef.current.entries()) {
        if (entry.model === currentModel && id !== activeTab.id) {
          entry.viewState = instance.saveViewState();
        }
      }
    }

    const liveIds = new Set(tabs.map((t) => t.id));
    for (const [id, entry] of modelsRef.current.entries()) {
      if (!liveIds.has(id)) {
        entry.model.dispose();
        modelsRef.current.delete(id);
      }
    }

    const langId = languageIdForFilename(activeTab.filePath ?? activeTab.title);
    let targetEntry = modelsRef.current.get(activeTab.id);
    if (!targetEntry) {
      const uri = monaco.Uri.parse(`inmemory://betterquery/${activeTab.id}.sql`);
      const existingByUri = monaco.editor.getModel(uri);
      const model =
        existingByUri ??
        monaco.editor.createModel(activeTab.sql, langId || BIGQUERY_LANGUAGE_ID, uri);
      targetEntry = { model, viewState: null };
      modelsRef.current.set(activeTab.id, targetEntry);
    } else {
      if (targetEntry.model.getValue() !== activeTab.sql) {
        targetEntry.model.setValue(activeTab.sql);
      }
      if (targetEntry.model.getLanguageId() !== langId) {
        monaco.editor.setModelLanguage(targetEntry.model, langId);
      }
    }

    if (instance.getModel() !== targetEntry.model) {
      instance.setModel(targetEntry.model);
      if (targetEntry.viewState) {
        instance.restoreViewState(targetEntry.viewState);
      }
      const pos = instance.getPosition();
      if (pos) {
        setTabCursorOffset(activeTab.id, targetEntry.model.getOffsetAt(pos));
      }
      instance.focus();
    }
  }, [activeTab, tabs, setTabCursorOffset]);

  // Trigger dry run on tab switch or billing project change
  useEffect(() => {
    if (activeTabId && profile?.billingProjectId?.trim()) {
      void triggerDryRun(activeTabId);
    }
  }, [activeTabId, profile?.billingProjectId, triggerDryRun]);

  // Sync Monaco theme with Dark/Light/System setting
  useEffect(() => {
    monaco.editor.setTheme(
      effectiveTheme === "light"
        ? BETTERQUERY_LIGHT_THEME
        : BETTERQUERY_DARK_THEME
    );
  }, [effectiveTheme]);

  // Apply dry-run inline red squiggles to active tab's model
  useEffect(() => {
    if (!activeTab) return;
    const entry = modelsRef.current.get(activeTab.id);
    const model = entry?.model;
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

  return <div ref={containerRef} className="h-full w-full" />;
}
