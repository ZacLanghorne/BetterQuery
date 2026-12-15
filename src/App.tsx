import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Database, FileCode2, FolderTree, Star } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { ConnectionModal } from "./components/ConnectionModal";
import { CopilotChatPanel } from "./components/copilot/CopilotChatPanel";
import { SqlDiffPreviewOverlay } from "./components/copilot/SqlDiffPreviewOverlay";
import { CostGuardModal } from "./components/editor/CostGuardModal";
import { EditorToolbar } from "./components/editor/EditorToolbar";
import { SqlEditor } from "./components/editor/SqlEditor";
import { TabBar } from "./components/editor/TabBar";
import { UnsavedChangesModal } from "./components/editor/UnsavedChangesModal";
import { DatabaseExplorer } from "./components/explorer/DatabaseExplorer";
import { EdaWorkspace } from "./components/eda/EdaWorkspace";
import { FavouritesSection } from "./components/explorer/FavouritesSection";
import { ObjectInspectorModal } from "./components/explorer/ObjectInspectorModal";
import { ProjectPickerModal } from "./components/explorer/ProjectPickerModal";
import { QuickSearchModal } from "./components/explorer/QuickSearchModal";
import { SaveQueryFavouriteModal } from "./components/explorer/SaveQueryFavouriteModal";
import { TemplatePickerModal } from "./components/explorer/TemplatePickerModal";
import { FileExplorer } from "./components/files/FileExplorer";
import { HeaderBar } from "./components/HeaderBar";
import { ResultsPanel } from "./components/results/ResultsPanel";
import {
  type SettingsCategoryId,
  SettingsModal,
} from "./components/SettingsModal";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { ErrorBoundary } from "./components/ui/ErrorBoundary";
import { ToastHost } from "./components/ui/ToastHost";
import {
  openUploadDataModal,
  UploadDataModal,
} from "./components/upload/UploadDataModal";
import {
  clearActiveDragPayload,
  readBetterQueryDrag,
} from "./lib/drag-payload";
import {
  isExternalOsFileDrag,
  normalizeDroppedPaths,
  OS_FILE_DROP_EVENT,
  OS_FILE_DROP_PANE_ATTR,
  type OsFileDropEventPayload,
  parseOsFileDropPane,
  partitionDroppedPaths,
  postOsFileDropToHost,
} from "./lib/os-file-drop";
import type { EditorPane } from "./lib/split-tabs";
import { normalizeIpcError, tauriApi } from "./lib/tauri-api";
import {
  loadWorkspaceLayout,
  saveWorkspaceLayout,
  type SidebarMode,
} from "./lib/workspace-layout";
import { useAuthStore } from "./store/useAuthStore";
import { useCopilotStore } from "./store/useCopilotStore";
import { useEdaStore } from "./store/useEdaStore";
import { useExplorerStore } from "./store/useExplorerStore";
import { useFilesStore } from "./store/useFilesStore";
import { useSettingsStore } from "./store/useSettingsStore";
import { useToastStore } from "./store/useToastStore";
import { useUpdateStore } from "./store/useUpdateStore";
import { useWorkspaceStore } from "./store/useWorkspaceStore";

export function App() {
  const { init: initAuth, profile, loading: authLoading } = useAuthStore();
  const {
    init: initSettings,
    loaded: settingsLoaded,
    settings,
  } = useSettingsStore();
  const {
    tabs,
    initTabs,
    initialized: tabsInitialized,
    createTab,
    requestCloseTab,
    selectTab,
    saveTab,
    saveTabAs,
    activeTabId,
    splitEnabled,
    activePane,
    leftTabId,
    rightTabId,
    focusPane,
    toggleSplit,
    splitTabToPane,
  } = useWorkspaceStore();
  const {
    initExplorer,
    loadProjects,
    loadDiscoveredProjects,
    setQuickSearchOpen,
    favourites,
  } = useExplorerStore();
  const {
    rootPath,
    openFolder,
    pickAndOpenFolder,
    pickAndOpenFile,
    refreshAllOpenDirs,
  } = useFilesStore();

  const [connectionOpen, setConnectionOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialCategory, setSettingsInitialCategory] =
    useState<SettingsCategoryId>("appearance");
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const { initCopilotListeners, toggleChat: toggleCopilotChat } =
    useCopilotStore();
  const edaOpen = useEdaStore((s) => s.open);
  const initialLayoutRef = useRef<ReturnType<typeof loadWorkspaceLayout> | null>(
    null
  );
  if (!initialLayoutRef.current) {
    initialLayoutRef.current = loadWorkspaceLayout();
  }
  const [sidebarOpen, setSidebarOpen] = useState(
    initialLayoutRef.current.sidebarOpen
  );
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>(
    initialLayoutRef.current.sidebarMode
  );
  const [sidebarWidth, setSidebarWidth] = useState(
    initialLayoutRef.current.sidebarWidth
  );
  const [editorRatio, setEditorRatio] = useState(
    initialLayoutRef.current.editorRatio
  );
  const [editorSplitRatio, setEditorSplitRatio] = useState(
    initialLayoutRef.current.editorSplitRatio
  );

  useEffect(() => {
    saveWorkspaceLayout({
      sidebarOpen,
      sidebarMode,
      sidebarWidth,
      editorRatio,
      editorSplitRatio,
    });
  }, [
    sidebarOpen,
    sidebarMode,
    sidebarWidth,
    editorRatio,
    editorSplitRatio,
  ]);
  const [dropHoverPane, setDropHoverPane] = useState<
    EditorPane | "split-right" | null
  >(null);
  const [osFileDropPane, setOsFileDropPane] = useState<EditorPane | null>(null);

  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const editorSplitContainerRef = useRef<HTMLDivElement | null>(null);
  const draggingVerticalRef = useRef(false);
  const draggingEditorSplitRef = useRef(false);
  const draggingSidebarRef = useRef(false);
  const restoredFolderRef = useRef(false);
  const checkedUpdatesOnBootRef = useRef(false);

  useEffect(() => {
    void initAuth();
    void initSettings();
    let cleanup: (() => void) | undefined;
    let cleanupCopilot: (() => void) | undefined;
    void initExplorer().then((fn) => {
      cleanup = fn;
    });
    void initCopilotListeners().then((fn) => {
      cleanupCopilot = fn;
    });
    return () => {
      cleanup?.();
      cleanupCopilot?.();
    };
  }, [initAuth, initSettings, initExplorer, initCopilotListeners]);

  // Prompt before closing the window when disk-backed tabs have unsaved changes
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    try {
      void getCurrentWindow()
        .onCloseRequested((event) => {
          if (useWorkspaceStore.getState().requestAppClose()) {
            event.preventDefault();
          }
        })
        .then((fn) => {
          if (disposed) {
            fn();
          } else {
            unlisten = fn;
          }
        })
        .catch(() => {});
    } catch {
      // Ignore outside Tauri runtime
    }
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (profile) {
      void loadProjects();
      void loadDiscoveredProjects();
    }
  }, [profile, loadProjects, loadDiscoveredProjects]);

  useEffect(() => {
    if (!authLoading && !tabsInitialized) {
      void initTabs(profile?.id ?? null, profile?.defaultLocation ?? "US");
    }
  }, [authLoading, tabsInitialized, profile?.id, profile?.defaultLocation, initTabs]);

  // Restore last opened workspace folder on startup if it still exists on disk
  useEffect(() => {
    if (!settingsLoaded || restoredFolderRef.current) return;
    restoredFolderRef.current = true;
    if (!settings.restoreLastWorkspaceFolder) return;
    const last = settings.lastWorkspaceFolder;
    if (!last) return;
    void tauriApi
      .fsStatFile(last)
      .then((st) => {
        if (st.exists) {
          void openFolder(last, false);
        }
      })
      .catch(() => {});
  }, [
    settingsLoaded,
    settings.restoreLastWorkspaceFolder,
    settings.lastWorkspaceFolder,
    openFolder,
  ]);

  // Run 24h-throttled background update check once settings load
  useEffect(() => {
    if (!settingsLoaded || checkedUpdatesOnBootRef.current) return;
    checkedUpdatesOnBootRef.current = true;
    void useUpdateStore.getState().runStartupCheck();
  }, [settingsLoaded]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        (e.key.toLowerCase() === "m" || e.code === "KeyM")
      ) {
        const target = e.target instanceof HTMLElement ? e.target : null;
        const isNonEditorInput =
          target !== null &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable) &&
          !target.closest(".monaco-editor");
        if (isNonEditorInput) return;
        e.preventDefault();
        const settingsState = useSettingsStore.getState();
        const next = !settingsState.settings.editorRenderMarkdown;
        void settingsState.updateSettings({
          ...settingsState.settings,
          editorRenderMarkdown: next,
        });
        useToastStore
          .getState()
          .showToast(`SQL Markdown: ${next ? "Rendered" : "Raw"}`, "info");
        return;
      }
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key === "k") {
        e.preventDefault();
        setQuickSearchOpen(true);
      } else if (key === "b") {
        e.preventDefault();
        setSidebarOpen((s) => !s);
      } else if (key === "e" && e.shiftKey) {
        e.preventDefault();
        setSidebarOpen(true);
        setSidebarMode((m) => (m === "files" ? "bigquery" : "files"));
      } else if (key === "o" && e.shiftKey) {
        e.preventDefault();
        void pickAndOpenFolder().then((opened) => {
          if (opened) {
            setSidebarOpen(true);
            setSidebarMode("files");
          }
        });
      } else if (key === "o") {
        e.preventDefault();
        void pickAndOpenFile();
      } else if (key === "s" && e.shiftKey && activeTabId) {
        e.preventDefault();
        void saveTabAs(activeTabId, rootPath).then((saved) => {
          if (saved && rootPath) void refreshAllOpenDirs();
        });
      } else if (key === "s" && activeTabId) {
        e.preventDefault();
        void saveTab(activeTabId, rootPath).then((saved) => {
          if (saved && rootPath) void refreshAllOpenDirs();
        });
      } else if (key === "t") {
        e.preventDefault();
        void createTab();
      } else if (key === "w" && activeTabId) {
        e.preventDefault();
        void requestCloseTab(activeTabId);
      } else if (e.key === "Tab" && tabs.length > 1) {
        e.preventDefault();
        const curIdx = tabs.findIndex((t) => t.id === activeTabId);
        const delta = e.shiftKey ? -1 : 1;
        const nextIdx = (curIdx + delta + tabs.length) % tabs.length;
        selectTab(tabs[nextIdx].id);
      } else if (key === "\\" || e.code === "Backslash") {
        e.preventDefault();
        void toggleSplit();
      } else if (key === "," ) {
        e.preventDefault();
        setSettingsInitialCategory("appearance");
        setSettingsOpen(true);
      } else if (key === "i" && e.shiftKey) {
        e.preventDefault();
        toggleCopilotChat();
      } else if (key === "/") {
        e.preventDefault();
        setShortcutsOpen((s) => !s);
      } else if (
        !e.altKey &&
        (e.key === "=" ||
          e.key === "+" ||
          e.code === "Equal" ||
          e.code === "NumpadAdd")
      ) {
        e.preventDefault();
        void useSettingsStore
          .getState()
          .adjustEditorFontSize(1)
          .then((sz) =>
            useToastStore
              .getState()
              .showToast(`Editor font size: ${sz}px`, "info", 1400)
          );
      } else if (
        !e.altKey &&
        (e.key === "-" ||
          e.key === "_" ||
          e.code === "Minus" ||
          e.code === "NumpadSubtract")
      ) {
        e.preventDefault();
        void useSettingsStore
          .getState()
          .adjustEditorFontSize(-1)
          .then((sz) =>
            useToastStore
              .getState()
              .showToast(`Editor font size: ${sz}px`, "info", 1400)
          );
      } else if (
        !e.altKey &&
        !e.shiftKey &&
        (e.key === "0" || e.code === "Digit0" || e.code === "Numpad0")
      ) {
        e.preventDefault();
        void useSettingsStore
          .getState()
          .resetEditorFontSize()
          .then((sz) =>
            useToastStore
              .getState()
              .showToast(`Editor font size reset (${sz}px)`, "info", 1400)
          );
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    createTab,
    requestCloseTab,
    selectTab,
    toggleSplit,
    saveTab,
    saveTabAs,
    tabs,
    activeTabId,
    rootPath,
    pickAndOpenFolder,
    pickAndOpenFile,
    refreshAllOpenDirs,
    setQuickSearchOpen,
    toggleCopilotChat,
  ]);

  useEffect(() => {
    const findTargetPane = (target: EventTarget | null): EditorPane | null => {
      const el =
        target instanceof Element
          ? target
          : target instanceof Node
            ? target.parentElement
            : null;
      if (!el) return null;
      const host = el.closest(`[${OS_FILE_DROP_PANE_ATTR}]`);
      return parseOsFileDropPane(host?.getAttribute(OS_FILE_DROP_PANE_ATTR));
    };

    const clearDrop = () => {
      setDropHoverPane(null);
      setOsFileDropPane(null);
    };

    const onWindowDragEnterOrOver = (e: globalThis.DragEvent) => {
      if (
        !isExternalOsFileDrag(
          e.dataTransfer,
          Boolean(readBetterQueryDrag(e.dataTransfer))
        )
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();

      const pane = findTargetPane(e.target);
      if (pane) {
        if (e.dataTransfer) {
          e.dataTransfer.dropEffect = "copy";
        }
        setOsFileDropPane((prev) => (prev === pane ? prev : pane));
      } else {
        if (e.dataTransfer) {
          e.dataTransfer.dropEffect = "none";
        }
        setOsFileDropPane((prev) => (prev !== null ? null : prev));
      }
    };

    const onWindowDragLeave = (e: globalThis.DragEvent) => {
      if (e.relatedTarget === null) {
        setOsFileDropPane(null);
      }
    };

    const onWindowDrop = (e: globalThis.DragEvent) => {
      if (
        !isExternalOsFileDrag(
          e.dataTransfer,
          Boolean(readBetterQueryDrag(e.dataTransfer))
        )
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      setOsFileDropPane(null);

      const pane = findTargetPane(e.target);
      if (!pane) {
        return;
      }

      const fileList = e.dataTransfer?.files;
      if (!fileList || fileList.length === 0) {
        useToastStore
          .getState()
          .showToast("Folders cannot be opened in the editor.", "error", 3500);
        return;
      }

      if (postOsFileDropToHost(fileList, pane)) {
        return;
      }

      // Non-WebView2 fallback: read dropped File contents into a new editor tab
      const files = Array.from(fileList);
      void (async () => {
        const targetPane = useWorkspaceStore.getState().splitEnabled
          ? pane
          : undefined;
        for (const file of files) {
          if (file.size > 10 * 1024 * 1024) {
            useToastStore
              .getState()
              .showToast(
                `File '${file.name}' is larger than 10 MiB and cannot be opened in the SQL editor.`,
                "error",
                4000
              );
            continue;
          }
          try {
            const text = await file.text();
            await useWorkspaceStore
              .getState()
              .createTab(text, file.name, targetPane);
          } catch (err) {
            useToastStore
              .getState()
              .showToast(normalizeIpcError(err).message, "error", 4000);
          }
        }
      })();
    };

    window.addEventListener("dragenter", onWindowDragEnterOrOver, true);
    window.addEventListener("dragover", onWindowDragEnterOrOver, true);
    window.addEventListener("dragleave", onWindowDragLeave, true);
    window.addEventListener("drop", onWindowDrop, true);
    window.addEventListener("dragend", clearDrop, true);
    return () => {
      window.removeEventListener("dragenter", onWindowDragEnterOrOver, true);
      window.removeEventListener("dragover", onWindowDragEnterOrOver, true);
      window.removeEventListener("dragleave", onWindowDragLeave, true);
      window.removeEventListener("drop", onWindowDrop, true);
      window.removeEventListener("dragend", clearDrop, true);
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    try {
      void listen<OsFileDropEventPayload>(
        OS_FILE_DROP_EVENT,
        async (event) => {
          const paths = normalizeDroppedPaths(event.payload.paths ?? []);
          if (paths.length === 0) {
            useToastStore
              .getState()
              .showToast(
                "Could not open dropped item. Only local files can be opened in the editor.",
                "error",
                4000
              );
            return;
          }
          const store = useWorkspaceStore.getState();
          const targetPane = store.splitEnabled ? event.payload.pane : undefined;
          const { dataFiles, editorFiles } = partitionDroppedPaths(paths);
          if (dataFiles.length > 0) {
            openUploadDataModal({ filePath: dataFiles[0] });
            if (dataFiles.length > 1) {
              useToastStore
                .getState()
                .showToast(
                  `Loaded first data file for upload (${dataFiles.length} data files dropped).`,
                  "info",
                  4000
                );
            }
          }
          for (const filePath of editorFiles) {
            try {
              await useWorkspaceStore
                .getState()
                .openFileInTab(filePath, targetPane);
            } catch (err) {
              useToastStore
                .getState()
                .showToast(normalizeIpcError(err).message, "error", 4000);
            }
          }
        }
      )
        .then((fn) => {
          if (disposed) {
            fn();
          } else {
            unlisten = fn;
          }
        })
        .catch(() => {});
    } catch {
      // Ignore outside Tauri runtime
    }
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (draggingVerticalRef.current && splitContainerRef.current) {
        const rect = splitContainerRef.current.getBoundingClientRect();
        if (rect.height > 0) {
          const next = (e.clientY - rect.top) / rect.height;
          setEditorRatio(Math.max(0.22, Math.min(0.8, next)));
        }
      }
      if (draggingEditorSplitRef.current && editorSplitContainerRef.current) {
        const rect = editorSplitContainerRef.current.getBoundingClientRect();
        if (rect.width > 0) {
          const next = (e.clientX - rect.left) / rect.width;
          setEditorSplitRatio(Math.max(0.25, Math.min(0.75, next)));
        }
      }
      if (draggingSidebarRef.current) {
        const nextWidth = Math.max(250, Math.min(520, e.clientX));
        setSidebarWidth(nextWidth);
      }
    };
    const onUp = () => {
      draggingVerticalRef.current = false;
      draggingEditorSplitRef.current = false;
      draggingSidebarRef.current = false;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-zinc-950 text-zinc-100">
      <HeaderBar
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((s) => !s)}
        onOpenConnection={() => setConnectionOpen(true)}
        onOpenSettings={() => {
          setSettingsInitialCategory("appearance");
          setSettingsOpen(true);
        }}
        onOpenShortcuts={() => setShortcutsOpen(true)}
      />

      <div className="flex min-h-0 flex-1">
        {sidebarOpen && (
          <>
            <div
              style={{ width: sidebarWidth }}
              className="flex h-full shrink-0 flex-col border-r border-zinc-800 bg-zinc-950"
            >
              {/* Left Sidebar Mode Switcher (Data Explorer | Favourites | Local Files) */}
              <div className="grid shrink-0 grid-cols-3 gap-0.5 border-b border-zinc-800 bg-zinc-900/40 p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setSidebarMode("bigquery")}
                  className={`flex items-center justify-center gap-1 rounded py-1 font-medium transition ${
                    sidebarMode === "bigquery"
                      ? "bg-zinc-800 text-zinc-100 shadow-xs"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <Database className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                  <span className="truncate">Explorer</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSidebarMode("favourites")}
                  className={`flex items-center justify-center gap-1 rounded py-1 font-medium transition ${
                    sidebarMode === "favourites"
                      ? "bg-zinc-800 text-zinc-100 shadow-xs"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <Star className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <span className="truncate">Favourites</span>
                  {favourites.length > 0 && (
                    <span className="rounded bg-zinc-950/70 px-1 text-[10px] font-normal text-zinc-400">
                      {favourites.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setSidebarMode("files")}
                  title="Local Workspace Files (Ctrl+Shift+E)"
                  className={`flex items-center justify-center gap-1 rounded py-1 font-medium transition ${
                    sidebarMode === "files"
                      ? "bg-zinc-800 text-zinc-100 shadow-xs"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <FolderTree className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span className="truncate">Files</span>
                </button>
              </div>

              <div className="min-h-0 flex-1">
                {sidebarMode === "bigquery" ? (
                  <DatabaseExplorer />
                ) : sidebarMode === "favourites" ? (
                  <FavouritesSection />
                ) : (
                  <FileExplorer />
                )}
              </div>
            </div>
            <div
              onMouseDown={() => {
                draggingSidebarRef.current = true;
              }}
              title="Drag to resize Explorer"
              className="w-1 shrink-0 cursor-col-resize bg-zinc-900 transition hover:bg-sky-500/40"
            />
          </>
        )}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {edaOpen ? (
            <ErrorBoundary variant="panel" title="EDA Workspace Error">
              <EdaWorkspace />
            </ErrorBoundary>
          ) : (
            <>
              {!splitEnabled && <TabBar pane="left" />}

              <main ref={splitContainerRef} className="flex min-h-0 flex-1 flex-col">
            <section
              style={{ height: `${editorRatio * 100}%` }}
              className="flex min-h-0 flex-col"
            >
              <EditorToolbar />
              <div className="relative flex min-h-0 flex-1 flex-col">
                {!splitEnabled ? (
                <div
                  data-os-file-drop-pane="left"
                  className="relative min-h-0 flex-1"
                  onDragOver={(e) => {
                    const payload = readBetterQueryDrag(e.dataTransfer);
                    if (
                      !payload ||
                      payload.type !== "editor-tab" ||
                      tabs.length < 2
                    ) {
                      return;
                    }
                    const rect = e.currentTarget.getBoundingClientRect();
                    if (e.clientX >= rect.left + rect.width * 0.55) {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      if (dropHoverPane !== "split-right") {
                        setDropHoverPane("split-right");
                      }
                    } else if (dropHoverPane === "split-right") {
                      setDropHoverPane(null);
                    }
                  }}
                  onDragLeave={(e) => {
                    if (
                      e.relatedTarget instanceof Node &&
                      e.currentTarget.contains(e.relatedTarget)
                    ) {
                      return;
                    }
                    if (dropHoverPane === "split-right") {
                      setDropHoverPane(null);
                    }
                  }}
                  onDrop={(e) => {
                    const payload = readBetterQueryDrag(e.dataTransfer);
                    const shouldSplit =
                      payload?.type === "editor-tab" &&
                      tabs.length >= 2 &&
                      dropHoverPane === "split-right";
                    setDropHoverPane(null);
                    if (!shouldSplit || payload?.type !== "editor-tab") return;
                    e.preventDefault();
                    e.stopPropagation();
                    clearActiveDragPayload();
                    splitTabToPane(payload.tabId, "right");
                  }}
                >
                  <SqlEditor tabId={activeTabId} pane="left" isFocusedPane />
                  {dropHoverPane === "split-right" && (
                    <div className="pointer-events-none absolute inset-y-2 right-2 left-1/2 z-20 flex items-center justify-center rounded-md border border-sky-400/60 bg-sky-500/15 text-xs font-medium text-sky-200 backdrop-blur-[1px]">
                      Drop to Split Right
                    </div>
                  )}
                  {osFileDropPane === "left" && (
                    <div className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center gap-2 rounded-lg border-2 border-dashed border-sky-400/70 bg-sky-500/10 text-xs font-medium text-sky-200 backdrop-blur-[1px]">
                      <FileCode2 className="h-4 w-4 text-sky-400" />
                      <span>Drop SQL file to open or data file to upload</span>
                    </div>
                  )}
                </div>
              ) : (
                <div
                  ref={editorSplitContainerRef}
                  className="flex min-h-0 flex-1 flex-row"
                >
                  {(["left", "right"] as const).map((pane, idx) => {
                    const paneTabId =
                      pane === "left" ? leftTabId : (rightTabId ?? "");
                    const paneWidth =
                      pane === "left"
                        ? `${editorSplitRatio * 100}%`
                        : `${(1 - editorSplitRatio) * 100}%`;
                    const isHovering = dropHoverPane === pane;
                    return (
                      <Fragment key={pane}>
                        {idx === 1 && (
                          <div
                            onMouseDown={() => {
                              draggingEditorSplitRef.current = true;
                            }}
                            title="Drag to resize split editors"
                            className="group flex w-1.5 shrink-0 cursor-col-resize items-center justify-center border-x border-zinc-800 bg-zinc-900/90 transition hover:bg-sky-500/20"
                          >
                            <div className="h-10 w-0.5 rounded-full bg-zinc-700 transition group-hover:bg-sky-400" />
                          </div>
                        )}
                        <div
                          data-os-file-drop-pane={pane}
                          style={{ width: paneWidth }}
                          onMouseDown={() => {
                            if (activePane !== pane) focusPane(pane);
                          }}
                          onDragOver={(e) => {
                            const payload = readBetterQueryDrag(e.dataTransfer);
                            if (
                              !payload ||
                              payload.type !== "editor-tab" ||
                              payload.fromPane === pane
                            ) {
                              return;
                            }
                            e.preventDefault();
                            e.dataTransfer.dropEffect = "move";
                            if (!isHovering) setDropHoverPane(pane);
                          }}
                          onDragLeave={(e) => {
                            if (
                              e.relatedTarget instanceof Node &&
                              e.currentTarget.contains(e.relatedTarget)
                            ) {
                              return;
                            }
                            if (dropHoverPane === pane) setDropHoverPane(null);
                          }}
                          onDrop={(e) => {
                            const payload = readBetterQueryDrag(e.dataTransfer);
                            setDropHoverPane(null);
                            if (
                              !payload ||
                              payload.type !== "editor-tab" ||
                              payload.fromPane === pane
                            ) {
                              return;
                            }
                            e.preventDefault();
                            e.stopPropagation();
                            clearActiveDragPayload();
                            splitTabToPane(payload.tabId, pane);
                          }}
                          className={`relative flex min-w-0 flex-col ${
                            isHovering
                              ? "ring-1 ring-inset ring-sky-500/60"
                              : ""
                          }`}
                        >
                          <TabBar pane={pane} />
                          <div className="min-h-0 flex-1">
                            <SqlEditor
                              tabId={paneTabId}
                              pane={pane}
                              isFocusedPane={activePane === pane}
                            />
                          </div>
                          {osFileDropPane === pane && (
                            <div className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center gap-2 rounded-lg border-2 border-dashed border-sky-400/70 bg-sky-500/10 text-xs font-medium text-sky-200 backdrop-blur-[1px]">
                              <FileCode2 className="h-4 w-4 text-sky-400" />
                              <span>
                                {pane === "left"
                                  ? "Drop SQL file to open in Left Pane, or data file to upload"
                                  : "Drop SQL file to open in Right Pane, or data file to upload"}
                              </span>
                            </div>
                          )}
                        </div>
                      </Fragment>
                    );
                  })}
                </div>
              )}
                <SqlDiffPreviewOverlay />
              </div>
            </section>

            <div
              onMouseDown={() => {
                draggingVerticalRef.current = true;
              }}
              title="Drag to resize editor and results"
              className="group flex h-2 shrink-0 cursor-row-resize items-center justify-center border-y border-zinc-800 bg-zinc-900/90 transition hover:bg-sky-500/20"
            >
              <div className="h-0.5 w-10 rounded-full bg-zinc-700 transition group-hover:bg-sky-400" />
            </div>

            <section
              style={{ height: `${(1 - editorRatio) * 100}%` }}
              className="min-h-0 flex-1"
            >
              <ErrorBoundary variant="panel" title="Results Panel Error">
                <ResultsPanel />
              </ErrorBoundary>
            </section>
          </main>
            </>
          )}
        </div>

        <ErrorBoundary variant="panel" title="Copilot Panel Error">
          <CopilotChatPanel
            onOpenCopilotSettings={() => {
              setSettingsInitialCategory("copilot");
              setSettingsOpen(true);
            }}
          />
        </ErrorBoundary>
      </div>

      <QuickSearchModal />
      <TemplatePickerModal />
      <SaveQueryFavouriteModal />
      <CostGuardModal />
      <UnsavedChangesModal />
      <ShortcutsModal
        openModal={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />
      <ConnectionModal
        openModal={connectionOpen}
        onClose={() => setConnectionOpen(false)}
      />
      <ProjectPickerModal />
      <ObjectInspectorModal />
      <UploadDataModal />
      <SettingsModal
        openModal={settingsOpen}
        initialCategory={settingsInitialCategory}
        onClose={() => setSettingsOpen(false)}
      />
      <ToastHost />
    </div>
  );
}
