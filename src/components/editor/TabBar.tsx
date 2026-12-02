import { Check, Copy, FileCode2, Link2, Loader2, Plus, Power, X } from "lucide-react";
import { useState } from "react";
import { isTabDirty, useWorkspaceStore } from "../../store/useWorkspaceStore";

export function TabBar() {
  const {
    tabs,
    activeTabId,
    selectTab,
    createTab,
    requestCloseTab,
    renameTab,
    endTabSession,
  } = useWorkspaceStore();

  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [copiedSession, setCopiedSession] = useState(false);

  const activeTab = tabs.find((t) => t.id === activeTabId);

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

  return (
    <div className="flex h-9 shrink-0 items-center justify-between border-b border-zinc-800 bg-zinc-950 px-2">
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const dirty = isTabDirty(tab);
          return (
            <div
              key={tab.id}
              onClick={() => selectTab(tab.id)}
              onDoubleClick={() => {
                if (tab.filePath) return;
                setEditingTabId(tab.id);
                setDraftTitle(tab.title);
              }}
              title={tab.filePath ?? tab.title}
              className={`group flex h-7 max-w-52 shrink-0 cursor-pointer items-center gap-1.5 rounded-t-md border px-2.5 text-xs transition select-none ${
                isActive
                  ? "border-zinc-700 border-b-zinc-900 bg-zinc-900 text-zinc-100"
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
          onClick={() => void createTab()}
          title="New Query Tab (Ctrl+T)"
          className="ml-1 flex h-6 w-6 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Active Tab Session Badge + End Session */}
      {activeTab?.sessionId && (
        <div className="ml-2 flex shrink-0 items-center gap-1.5 rounded-full border border-violet-500/35 bg-violet-500/12 px-2.5 py-0.5 text-[11px] text-violet-200">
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
    </div>
  );
}
