import {
  ArrowLeftFromLine,
  ArrowRightFromLine,
  Check,
  Columns2,
  Copy,
  CopyPlus,
  ExternalLink,
  FileCode2,
  Link2,
  Loader2,
  PanelRightClose,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Save,
  SaveAll,
  X,
} from "lucide-react";
import { useState } from "react";
import {
  clearActiveDragPayload,
  readBetterQueryDrag,
  startBetterQueryDrag,
} from "../../lib/drag-payload";
import { getPaneTabs, type EditorPane } from "../../lib/split-tabs";
import { useFilesStore } from "../../store/useFilesStore";
import { useToastStore } from "../../store/useToastStore";
import { isTabDirty, useWorkspaceStore } from "../../store/useWorkspaceStore";
import {
  ContextMenu,
  type ContextMenuItem,
  type ContextMenuState,
} from "../ui/ContextMenu";

export interface TabBarProps {
  pane?: EditorPane;
}

export function TabBar({ pane = "left" }: TabBarProps) {
  const {
    tabs,
    activeTabId,
    splitEnabled,
    activePane,
    leftTabId,
    rightTabId,
    paneByTabId,
    selectTab,
    createTab,
    duplicateTab,
    requestCloseTab,
    closeOtherTabs,
    closeTabsToRight,
    renameTab,
    saveTab,
    saveTabAs,
    reloadTabFromDisk,
    endTabSession,
    focusPane,
    toggleSplit,
    splitTabToPane,
    closeSplit,
  } = useWorkspaceStore();
  const { rootPath, refreshAllOpenDirs, revealInExplorer } = useFilesStore();
  const { showToast } = useToastStore();

  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [copiedSession, setCopiedSession] = useState(false);
  const [isDropTarget, setIsDropTarget] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const paneTabs = getPaneTabs(tabs, { splitEnabled, paneByTabId }, pane);
  const paneActiveTabId = splitEnabled
    ? pane === "right"
      ? rightTabId
      : leftTabId
    : activeTabId;
  const isFocusedPane = !splitEnabled || activePane === pane;
  const activeTab =
    paneTabs.find((t) => t.id === paneActiveTabId) ?? paneTabs[0];

  const commitRename = () => {
    if (editingTabId && draftTitle.trim()) {
      renameTab(editingTabId, draftTitle.trim());
    }
    setEditingTabId(null);
  };

  const handleCopySessionId = async (sid: string) => {
    await navigator.clipboard.writeText(sid);
    setCopiedSession(true);
    window.setTimeout(() => setCopiedSession(false), 1500);
  };

  const openTabContextMenu = (
    e: React.MouseEvent,
    tab: (typeof tabs)[number],
    tabIndex: number
  ) => {
    e.preventDefault();
    e.stopPropagation();

    const items: ContextMenuItem[] = [];
    if (!tab.filePath) {
      items.push({
        kind: "action",
        id: "tab-rename",
        label: "Rename Tab",
        icon: <Pencil className="h-3.5 w-3.5 text-zinc-400" />,
        onSelect: () => {
          setEditingTabId(tab.id);
          setDraftTitle(tab.title);
        },
      });
    }

    items.push(
      {
        kind: "action",
        id: "tab-duplicate",
        label: "Duplicate Tab",
        icon: <CopyPlus className="h-3.5 w-3.5 text-zinc-400" />,
        onSelect: () => duplicateTab(tab.id).then(() => undefined),
      },
      { kind: "separator", id: "sep-tab-save" },
      {
        kind: "action",
        id: "tab-save",
        label: "Save",
        icon: <Save className="h-3.5 w-3.5 text-sky-400" />,
        shortcut: "Ctrl+S",
        onSelect: async () => {
          const saved = await saveTab(tab.id, rootPath);
          if (saved && rootPath) void refreshAllOpenDirs();
        },
      },
      {
        kind: "action",
        id: "tab-save-as",
        label: "Save As...",
        icon: <SaveAll className="h-3.5 w-3.5 text-zinc-400" />,
        shortcut: "Ctrl+Shift+S",
        onSelect: async () => {
          const saved = await saveTabAs(tab.id, rootPath);
          if (saved && rootPath) void refreshAllOpenDirs();
        },
      }
    );

    if (tab.filePath) {
      const filePath = tab.filePath;
      items.push(
        {
          kind: "action",
          id: "tab-reload",
          label: "Reload from Disk",
          icon: <RefreshCw className="h-3.5 w-3.5 text-zinc-400" />,
          onSelect: () => reloadTabFromDisk(tab.id),
        },
        {
          kind: "action",
          id: "tab-copy-path",
          label: "Copy File Path",
          icon: <Copy className="h-3.5 w-3.5 text-zinc-400" />,
          onSelect: async () => {
            await navigator.clipboard.writeText(filePath);
            showToast("Copied file path", "success");
          },
        },
        {
          kind: "action",
          id: "tab-reveal",
          label: "Reveal in Explorer",
          icon: <ExternalLink className="h-3.5 w-3.5 text-zinc-400" />,
          onSelect: () => revealInExplorer(filePath),
        }
      );
    }

    if (tab.sessionId) {
      const sessionId = tab.sessionId;
      items.push(
        { kind: "separator", id: "sep-tab-session" },
        {
          kind: "action",
          id: "tab-copy-session",
          label: "Copy Session ID",
          icon: <Copy className="h-3.5 w-3.5 text-violet-400" />,
          onSelect: async () => {
            await navigator.clipboard.writeText(sessionId);
            showToast("Copied Session ID", "success");
          },
        },
        {
          kind: "action",
          id: "tab-end-session",
          label: "End Session",
          danger: true,
          disabled: tab.sessionAborting,
          icon: <Power className="h-3.5 w-3.5" />,
          onSelect: () => endTabSession(tab.id),
        }
      );
    }

    if (!splitEnabled) {
      items.push(
        { kind: "separator", id: "sep-tab-split" },
        {
          kind: "action",
          id: "tab-split-right",
          label: "Split Right",
          icon: <Columns2 className="h-3.5 w-3.5 text-sky-400" />,
          shortcut: "Ctrl+\\",
          disabled: tabs.length < 2,
          onSelect: () => splitTabToPane(tab.id, "right"),
        }
      );
    } else {
      items.push(
        { kind: "separator", id: "sep-tab-split" },
        pane === "left"
          ? {
              kind: "action",
              id: "tab-move-right",
              label: "Move to Right Pane",
              icon: <ArrowRightFromLine className="h-3.5 w-3.5 text-sky-400" />,
              onSelect: () => splitTabToPane(tab.id, "right"),
            }
          : {
              kind: "action",
              id: "tab-move-left",
              label: "Move to Left Pane",
              icon: <ArrowLeftFromLine className="h-3.5 w-3.5 text-sky-400" />,
              onSelect: () => splitTabToPane(tab.id, "left"),
            },
        {
          kind: "action",
          id: "tab-close-split",
          label: "Close Split View",
          icon: <PanelRightClose className="h-3.5 w-3.5 text-zinc-400" />,
          shortcut: "Ctrl+\\",
          onSelect: () => closeSplit(pane),
        }
      );
    }

    items.push(
      { kind: "separator", id: "sep-tab-close" },
      {
        kind: "action",
        id: "tab-close",
        label: "Close Tab",
        shortcut: "Ctrl+W",
        onSelect: () => requestCloseTab(tab.id),
      },
      {
        kind: "action",
        id: "tab-close-others",
        label: "Close Other Tabs",
        disabled: paneTabs.length <= 1,
        onSelect: () => closeOtherTabs(tab.id),
      },
      {
        kind: "action",
        id: "tab-close-right",
        label: "Close Tabs to the Right",
        disabled: tabIndex >= paneTabs.length - 1,
        onSelect: () => closeTabsToRight(tab.id),
      }
    );

    setContextMenu({ x: e.clientX, y: e.clientY, items });
  };

  const handleBarDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    const payload = readBetterQueryDrag(e.dataTransfer);
    if (
      !payload ||
      payload.type !== "editor-tab" ||
      !splitEnabled ||
      payload.fromPane === pane
    ) {
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (!isDropTarget) setIsDropTarget(true);
  };

  const handleBarDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (
      e.relatedTarget instanceof Node &&
      e.currentTarget.contains(e.relatedTarget)
    ) {
      return;
    }
    setIsDropTarget(false);
  };

  const handleBarDrop = (e: React.DragEvent<HTMLDivElement>) => {
    const payload = readBetterQueryDrag(e.dataTransfer);
    setIsDropTarget(false);
    if (
      !payload ||
      payload.type !== "editor-tab" ||
      !splitEnabled ||
      payload.fromPane === pane
    ) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    clearActiveDragPayload();
    splitTabToPane(payload.tabId, pane);
  };

  return (
    <div
      onMouseDown={() => {
        if (splitEnabled && !isFocusedPane) {
          focusPane(pane);
        }
      }}
      onDragOver={handleBarDragOver}
      onDragLeave={handleBarDragLeave}
      onDrop={handleBarDrop}
      className={`flex h-9 shrink-0 items-center justify-between border-b border-zinc-800 bg-zinc-950 px-2 transition-colors ${
        isDropTarget ? "bg-sky-500/10 ring-1 ring-inset ring-sky-500/60" : ""
      }`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {paneTabs.map((tab, tabIndex) => {
          const isActive = tab.id === activeTab?.id;
          const dirty = isTabDirty(tab);
          return (
            <div
              key={tab.id}
              draggable={editingTabId !== tab.id}
              onDragStart={(e) => {
                startBetterQueryDrag(e.dataTransfer, {
                  type: "editor-tab",
                  tabId: tab.id,
                  fromPane: pane,
                  title: tab.title,
                });
              }}
              onDragEnd={() => {
                clearActiveDragPayload();
                setIsDropTarget(false);
              }}
              onClick={() => selectTab(tab.id)}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  e.stopPropagation();
                }
              }}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  e.stopPropagation();
                  void requestCloseTab(tab.id);
                }
              }}
              onDoubleClick={() => {
                if (tab.filePath) return;
                setEditingTabId(tab.id);
                setDraftTitle(tab.title);
              }}
              onContextMenu={(e) => openTabContextMenu(e, tab, tabIndex)}
              title={tab.filePath ?? tab.title}
              className={`group flex h-7 max-w-52 shrink-0 cursor-pointer items-center gap-1.5 rounded-t-md border px-2.5 text-xs transition select-none ${
                isActive
                  ? isFocusedPane
                    ? `border-zinc-700 border-b-zinc-900 bg-zinc-900 text-zinc-100 ${
                        splitEnabled ? "border-t-sky-500" : ""
                      }`
                    : "border-zinc-800 border-b-zinc-900/80 bg-zinc-900/50 text-zinc-300"
                  : "border-transparent bg-transparent text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200"
              }`}
            >
              {tab.running ? (
                <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
              ) : tab.sessionId ? (
                <span
                  title={`Active session (${tab.location})`}
                  className="h-2 w-2 shrink-0 rounded-full bg-violet-400"
                />
              ) : tab.sessionEnabled ? (
                <span
                  title="Session mode armed (starts on first query)"
                  className="h-2 w-2 shrink-0 rounded-full border border-violet-400"
                />
              ) : tab.filePath ? (
                <FileCode2 className="h-3 w-3 shrink-0 text-sky-400" />
              ) : null}

              {editingTabId === tab.id ? (
                <input
                  type="text"
                  autoFocus
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitRename();
                    if (e.key === "Escape") setEditingTabId(null);
                  }}
                  onClick={(e) => e.stopPropagation()}
                  className="w-28 rounded bg-zinc-950 px-1 text-xs text-zinc-100 outline-none ring-1 ring-sky-500"
                />
              ) : (
                <span className="truncate">{tab.title}</span>
              )}

              {dirty && (
                <span
                  title="Unsaved file changes"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400"
                />
              )}

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void requestCloseTab(tab.id);
                }}
                title="Close tab (Ctrl+W)"
                className="ml-0.5 rounded p-0.5 text-zinc-500 opacity-70 hover:bg-zinc-800 hover:text-zinc-100 group-hover:opacity-100"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}

        <button
          type="button"
          onClick={() => void createTab("", undefined, pane)}
          title="New Query Tab (Ctrl+T)"
          className="ml-1 flex h-6 w-6 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Right actions: Active Tab Session Badge + Split/Unsplit Toggle */}
      <div className="ml-2 flex shrink-0 items-center gap-1.5">
        {activeTab?.sessionId && (
          <div className="flex shrink-0 items-center gap-1.5 rounded-full border border-violet-500/35 bg-violet-500/12 px-2.5 py-0.5 text-[11px] text-violet-200">
            <Link2 className="h-3 w-3 text-violet-400" />
            <span className="font-medium">Session</span>
            <button
              type="button"
              onClick={() => void handleCopySessionId(activeTab.sessionId!)}
              title={`Copy full Session ID: ${activeTab.sessionId}`}
              className="flex items-center gap-1 font-mono-code text-violet-300 hover:text-white"
            >
              <span>{activeTab.sessionId.slice(0, 12)}…</span>
              {copiedSession ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3 opacity-70" />
              )}
            </button>
            <span className="text-violet-400/70">·</span>
            <span className="font-medium text-violet-300">{activeTab.location}</span>
            <button
              type="button"
              onClick={() => void endTabSession(activeTab.id)}
              disabled={activeTab.sessionAborting}
              title="Runs CALL BQ.ABORT_SESSION(); and resets session state"
              className="ml-1 flex items-center gap-1 rounded-full bg-violet-500/20 px-2 py-0.5 text-[10px] font-medium text-violet-100 transition hover:bg-rose-500/30 hover:text-rose-100 disabled:opacity-50"
            >
              <Power className="h-2.5 w-2.5" />
              <span>{activeTab.sessionAborting ? "Ending..." : "End Session"}</span>
            </button>
          </div>
        )}

        {(!splitEnabled || pane === "right") && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void toggleSplit();
            }}
            title={
              splitEnabled
                ? "Close Split View (Ctrl+\\)"
                : "Split Editor Right (Ctrl+\\)"
            }
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
          >
            {splitEnabled ? (
              <PanelRightClose className="h-3.5 w-3.5" />
            ) : (
              <Columns2 className="h-3.5 w-3.5" />
            )}
          </button>
        )}
      </div>

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </div>
  );
}
