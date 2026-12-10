import { FolderPlus, Loader2, RefreshCw, Search, X } from "lucide-react";
import { useExplorerStore } from "../../store/useExplorerStore";
import { ResourceTree } from "./ResourceTree";

export function DatabaseExplorer() {
  const {
    isSyncing,
    syncProgress,
    sidebarFilter,
    searchAllProjects,
    sidebarSearchingRemote,
    sidebarSearchNotice,
    refreshAll,
    cancelSync,
    setSidebarFilter,
    setSearchAllProjects,
    setQuickSearchOpen,
    setProjectPickerOpen,
  } = useExplorerStore();

  const pct =
    syncProgress && syncProgress.datasetsTotal > 0
      ? Math.min(
          100,
          Math.round(
            (syncProgress.datasetsDone / syncProgress.datasetsTotal) * 100
          )
        )
      : 0;

  return (
    <aside className="flex h-full flex-col bg-zinc-950">
      {/* Header */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-zinc-800 px-3">
        <span className="text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
          Data Explorer
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setProjectPickerOpen(true)}
            title="Add / Manage GCP Projects"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
          >
            <FolderPlus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setQuickSearchOpen(true)}
            title="Quick Search (Ctrl+K)"
            className="rounded px-1.5 py-0.5 text-[10px] text-zinc-400 ring-1 ring-zinc-800 hover:bg-zinc-900 hover:text-zinc-200"
          >
            Ctrl+K
          </button>
          {isSyncing ? (
            <button
              type="button"
              onClick={() => void cancelSync()}
              title="Cancel background metadata sync"
              className="flex items-center gap-1 rounded bg-rose-500/15 px-2 py-0.5 text-[11px] text-rose-300 hover:bg-rose-500/25"
            >
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void refreshAll()}
              title="Refresh metadata across all configured projects"
              className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Sync Progress Strip */}
      {syncProgress && (isSyncing || syncProgress.phase === "error") && (
        <div className="border-b border-zinc-800 bg-zinc-900/40 px-2.5 py-1.5 text-[11px]">
          <div className="flex items-center justify-between gap-2">
            <span
              className={`truncate ${
                syncProgress.phase === "error"
                  ? "text-rose-300"
                  : "text-zinc-300"
              }`}
            >
              {syncProgress.message}
            </span>
            {syncProgress.datasetsTotal > 0 && (
              <span className="shrink-0 font-mono-code text-[10px] text-zinc-400">
                {syncProgress.datasetsDone}/{syncProgress.datasetsTotal}
              </span>
            )}
          </div>
          {isSyncing && syncProgress.datasetsTotal > 0 && (
            <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-zinc-800">
              <div
                style={{ width: `${pct}%` }}
                className="h-full bg-sky-500 transition-all"
              />
            </div>
          )}
        </div>
      )}

      {/* Unified Filter Input */}
      <div className="space-y-1.5 border-b border-zinc-800 p-2">
        <div className="relative">
          <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-zinc-500" />
          <input
            type="text"
            value={sidebarFilter}
            onChange={(e) => void setSidebarFilter(e.target.value)}
            placeholder={
              searchAllProjects
                ? "Search all accessible projects..."
                : "Search Explorer projects, datasets & tables..."
            }
            className="w-full rounded-md border border-zinc-800 bg-zinc-900 py-1.5 pr-7 pl-8 text-xs text-zinc-200 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
          />
          {sidebarFilter && (
            <button
              type="button"
              onClick={() => void setSidebarFilter("")}
              className="absolute top-1.5 right-1.5 rounded p-0.5 text-zinc-500 hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 px-0.5">
          <button
            type="button"
            role="switch"
            aria-checked={searchAllProjects}
            onClick={() => setSearchAllProjects(!searchAllProjects)}
            title="By default searches only projects added to Explorer. Toggle on to search across all accessible GCP projects."
            className="group flex items-center gap-2 text-[11px] text-zinc-400 hover:text-zinc-200"
          >
            <span
              className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors ${
                searchAllProjects
                  ? "border-sky-500/70 bg-sky-600"
                  : "border-zinc-700 bg-zinc-800"
              }`}
            >
              <span
                className={`inline-block h-2.5 w-2.5 rounded-full bg-white transition-transform ${
                  searchAllProjects ? "translate-x-3.5" : "translate-x-0.5"
                }`}
              />
            </span>
            <span className={searchAllProjects ? "font-medium text-sky-300" : ""}>
              Search all projects
            </span>
          </button>

          {sidebarSearchingRemote && (
            <span className="flex items-center gap-1 text-[10px] text-sky-400">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>Searching...</span>
            </span>
          )}
        </div>

        {searchAllProjects && sidebarFilter.trim().length === 1 && (
          <div className="px-0.5 text-[10px] text-zinc-500">
            Type 2+ characters to search across all projects
          </div>
        )}

        {searchAllProjects && sidebarSearchNotice && (
          <div className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[10px] leading-snug text-amber-300">
            {sidebarSearchNotice}
          </div>
        )}
      </div>

      <ResourceTree />
    </aside>
  );
}
