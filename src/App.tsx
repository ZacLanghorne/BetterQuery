import { Database, FolderTree } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ConnectionModal } from "./components/ConnectionModal";
import { CostGuardModal } from "./components/editor/CostGuardModal";
import { EditorToolbar } from "./components/editor/EditorToolbar";
import { SqlEditor } from "./components/editor/SqlEditor";
import { TabBar } from "./components/editor/TabBar";
import { UnsavedChangesModal } from "./components/editor/UnsavedChangesModal";
import { DatabaseExplorer } from "./components/explorer/DatabaseExplorer";
import { QuickSearchModal } from "./components/explorer/QuickSearchModal";
import { FileExplorer } from "./components/files/FileExplorer";
import { HeaderBar } from "./components/HeaderBar";
import { ResultsPanel } from "./components/results/ResultsPanel";
import { SettingsModal } from "./components/SettingsModal";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { tauriApi } from "./lib/tauri-api";
import { useAuthStore } from "./store/useAuthStore";
import { useExplorerStore } from "./store/useExplorerStore";
import { useFilesStore } from "./store/useFilesStore";
import { useSettingsStore } from "./store/useSettingsStore";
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
  } = useWorkspaceStore();
  const { initExplorer, loadProjects, setQuickSearchOpen } = useExplorerStore();
  const {
    rootPath,
    openFolder,
    pickAndOpenFolder,
    pickAndOpenFile,
    refreshAllOpenDirs,
  } = useFilesStore();

  const [connectionOpen, setConnectionOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarMode, setSidebarMode] = useState<"bigquery" | "files">(
    "bigquery"
  );
  const [sidebarWidth, setSidebarWidth] = useState(290);
  const [editorRatio, setEditorRatio] = useState(0.52);

  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const draggingVerticalRef = useRef(false);
  const draggingSidebarRef = useRef(false);
  const restoredFolderRef = useRef(false);

  useEffect(() => {
    void initAuth();
    void initSettings();
    let cleanup: (() => void) | undefined;
    void initExplorer().then((fn) => {
      cleanup = fn;
    });
    return () => {
      cleanup?.();
    };
  }, [initAuth, initSettings, initExplorer]);

  useEffect(() => {
    if (profile) {
      void loadProjects();
    }
  }, [profile, loadProjects]);

  useEffect(() => {
    if (!authLoading && !tabsInitialized) {
      void initTabs(profile?.id ?? null, profile?.defaultLocation ?? "US");
    }
  }, [authLoading, tabsInitialized, profile?.id, profile?.defaultLocation, initTabs]);

  // Restore last opened workspace folder on startup if it still exists on disk
  useEffect(() => {
    if (!settingsLoaded || restoredFolderRef.current) return;
    restoredFolderRef.current = true;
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
  }, [settingsLoaded, settings.lastWorkspaceFolder, openFolder]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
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
      } else if (key === ",") {
        e.preventDefault();
        setSettingsOpen(true);
      } else if (key === "/") {
        e.preventDefault();
        setShortcutsOpen((s) => !s);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    createTab,
    requestCloseTab,
    selectTab,
    saveTab,
    saveTabAs,
    tabs,
    activeTabId,
    rootPath,
    pickAndOpenFolder,
    pickAndOpenFile,
    refreshAllOpenDirs,
    setQuickSearchOpen,
  ]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (draggingVerticalRef.current && splitContainerRef.current) {
        const rect = splitContainerRef.current.getBoundingClientRect();
        if (rect.height > 0) {
          const next = (e.clientY - rect.top) / rect.height;
          setEditorRatio(Math.max(0.22, Math.min(0.8, next)));
        }
      }
      if (draggingSidebarRef.current) {
        const nextWidth = Math.max(220, Math.min(520, e.clientX));
        setSidebarWidth(nextWidth);
      }
    };
    const onUp = () => {
      draggingVerticalRef.current = false;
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
    <div className="flex h-screen w-screen flex-col bg-zinc-950 text-zinc-100">
      <HeaderBar
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((s) => !s)}
        onOpenConnection={() => setConnectionOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
      />

      <div className="flex min-h-0 flex-1">
        {sidebarOpen && (
          <>
            <div
              style={{ width: sidebarWidth }}
              className="flex h-full shrink-0 flex-col border-r border-zinc-800 bg-zinc-950"
            >
              {/* Left Sidebar Mode Switcher (BigQuery Explorer vs Local Files) */}
              <div className="grid shrink-0 grid-cols-2 border-b border-zinc-800 bg-zinc-900/40 p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setSidebarMode("bigquery")}
                  className={`flex items-center justify-center gap-1.5 rounded py-1 font-medium transition ${
                    sidebarMode === "bigquery"
                      ? "bg-zinc-800 text-zinc-100 shadow-xs"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <Database className="h-3.5 w-3.5 text-sky-400" />
                  <span>BigQuery</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSidebarMode("files")}
                  title="Local Workspace Files (Ctrl+Shift+E)"
                  className={`flex items-center justify-center gap-1.5 rounded py-1 font-medium transition ${
                    sidebarMode === "files"
                      ? "bg-zinc-800 text-zinc-100 shadow-xs"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <FolderTree className="h-3.5 w-3.5 text-amber-400" />
                  <span>Files</span>
                </button>
              </div>

              <div className="min-h-0 flex-1">
                {sidebarMode === "bigquery" ? (
                  <DatabaseExplorer />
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

        <div className="flex min-w-0 flex-1 flex-col">
          <TabBar />

          <main ref={splitContainerRef} className="flex min-h-0 flex-1 flex-col">
            <section
              style={{ height: `${editorRatio * 100}%` }}
              className="flex min-h-0 flex-col"
            >
              <EditorToolbar />
              <div className="min-h-0 flex-1">
                <SqlEditor />
              </div>
            </section>

            <div
              onMouseDown={() => {
                draggingVerticalRef.current = true;
              }}
              title="Drag to resize editor and results"
              className="h-1.5 shrink-0 cursor-row-resize border-y border-zinc-800 bg-zinc-900 transition hover:bg-sky-500/40"
            />

            <section
              style={{ height: `${(1 - editorRatio) * 100}%` }}
              className="min-h-0 flex-1"
            >
              <ResultsPanel />
            </section>
          </main>
        </div>
      </div>

      <QuickSearchModal />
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
      <SettingsModal
        openModal={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}
