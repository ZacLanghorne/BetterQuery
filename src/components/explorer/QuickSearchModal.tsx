import {
  Code2,
  Copy,
  CornerDownLeft,
  Database,
  FilePlus2,
  FolderPlus,
  Loader2,
  Play,
  Plus,
  Search,
  Star,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  resolveFavouriteDisplay,
  searchFavouritesFlat,
} from "../../lib/favourites-tree";
import { filterDiscoveredProjects } from "../../lib/project-picker";
import { normalizeIpcError, tauriApi } from "../../lib/tauri-api";
import {
  mapResourceTypeToFavKind,
  useExplorerStore,
} from "../../store/useExplorerStore";
import { useToastStore } from "../../store/useToastStore";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import type { DiscoveredProject, FavouriteItem, SearchHit } from "../../types/ipc";
import { ResourceTypeIcon } from "./ResourceTree";

export function QuickSearchModal() {
  const {
    quickSearchOpen,
    setQuickSearchOpen,
    projects,
    discoveredProjects,
    favourites,
    favouriteFolders,
    searchAllProjects,
    setSearchAllProjects,
    selectResource,
    previewResource,
    toggleFavourite,
    addProjects,
    setProjectPickerOpen,
  } = useExplorerStore();
  const { createTab } = useWorkspaceStore();
  const { showToast } = useToastStore();

  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [remoteSearching, setRemoteSearching] = useState(false);
  const [remoteNotice, setRemoteNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!quickSearchOpen) return;
    setQuery("");
    setActiveIndex(0);
    setRemoteSearching(false);
    setRemoteNotice(null);
    void tauriApi.explorerSearchResources("", 60).then(setHits).catch(() => {});
  }, [quickSearchOpen]);

  useEffect(() => {
    if (!quickSearchOpen) return;
    let cancelled = false;
    const trimmed = query.trim();

    setRemoteNotice(null);
    void tauriApi
      .explorerSearchResources(query, 60)
      .then((res) => {
        if (!cancelled) {
          setHits(res);
          setActiveIndex(0);
        }
      })
      .catch(() => {});

    if (!searchAllProjects || trimmed.length < 2) {
      setRemoteSearching(false);
      return () => {
        cancelled = true;
      };
    }

    setRemoteSearching(true);
    const timer = setTimeout(() => {
      void tauriApi
        .explorerSearchAllProjects(query, 60)
        .then((res) => {
          if (cancelled) return;
          setHits(res.hits);
          setActiveIndex(0);
          setRemoteSearching(false);
          setRemoteNotice(res.notice);
        })
        .catch((err) => {
          if (cancelled) return;
          setRemoteSearching(false);
          setRemoteNotice(normalizeIpcError(err).message);
        });
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, quickSearchOpen, searchAllProjects]);

  const configuredIds = useMemo(
    () => new Set(projects.map((p) => p.projectId)),
    [projects]
  );

  const favouriteHits = useMemo(() => {
    if (!query.trim()) return [];
    return searchFavouritesFlat(favouriteFolders, favourites, query, 8);
  }, [favouriteFolders, favourites, query]);

  const unaddedProjects = useMemo(() => {
    if (!query.trim()) return [];
    return filterDiscoveredProjects(
      discoveredProjects,
      query,
      configuredIds,
      "unadded"
    ).slice(0, 8);
  }, [discoveredProjects, query, configuredIds]);

  const totalItems = favouriteHits.length + hits.length + unaddedProjects.length;

  if (!quickSearchOpen) return null;

  const chooseFavourite = (fav: FavouriteItem, preview = false) => {
    setQuickSearchOpen(false);
    const display = resolveFavouriteDisplay(fav);
    if (fav.kind === "query") {
      void createTab(fav.sqlText ?? "", display.primaryName);
      return;
    }
    if (fav.kind === "project" || fav.kind === "dataset") {
      window.dispatchEvent(
        new CustomEvent("betterquery:insert-sql", {
          detail: display.insertText,
        })
      );
      return;
    }
    if (
      preview &&
      display.resolvedType !== "ROUTINE" &&
      fav.datasetId &&
      fav.resourceName
    ) {
      void previewResource({
        projectId: fav.projectId,
        datasetId: fav.datasetId,
        resourceName: fav.resourceName,
        resourceType: display.resolvedType,
      });
      return;
    }
    if (fav.datasetId && fav.resourceName) {
      void selectResource({
        projectId: fav.projectId,
        datasetId: fav.datasetId,
        resourceName: fav.resourceName,
        resourceType: display.resolvedType,
      });
    }
    window.dispatchEvent(
      new CustomEvent("betterquery:insert-sql", {
        detail: display.insertText,
      })
    );
  };

  const chooseUnaddedProject = async (proj: DiscoveredProject) => {
    setQuickSearchOpen(false);
    try {
      await addProjects([proj.projectId], true);
      showToast(`Added ${proj.projectId} to Explorer`, "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : String(err),
        "error"
      );
    }
  };

  const chooseHit = (hit: SearchHit, preview = false) => {
    setQuickSearchOpen(false);
    if (hit.resourceType === "DATASET") {
      void navigator.clipboard.writeText(`\`${hit.fqn}\``);
      return;
    }
    if (preview && hit.resourceType !== "ROUTINE") {
      void previewResource({
        projectId: hit.projectId,
        datasetId: hit.datasetId,
        resourceName: hit.resourceName,
        resourceType: hit.resourceType,
      });
      return;
    }
    void selectResource({
      projectId: hit.projectId,
      datasetId: hit.datasetId,
      resourceName: hit.resourceName,
      resourceType: hit.resourceType,
    });
    window.dispatchEvent(
      new CustomEvent("betterquery:insert-sql", {
        detail: `\`${hit.fqn}\``,
      })
    );
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setQuickSearchOpen(false);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, Math.max(0, totalItems - 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter" && totalItems > 0) {
      e.preventDefault();
      if (activeIndex < favouriteHits.length) {
        const match = favouriteHits[activeIndex];
        if (match) chooseFavourite(match.fav, e.shiftKey);
      } else if (activeIndex < favouriteHits.length + hits.length) {
        chooseHit(hits[activeIndex - favouriteHits.length], e.shiftKey);
      } else {
        const proj = unaddedProjects[activeIndex - favouriteHits.length - hits.length];
        if (proj) {
          void chooseUnaddedProject(proj);
        }
      }
    }
  };

  return (
    <div
      onClick={() => setQuickSearchOpen(false)}
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 pt-20 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl"
      >
        <div className="flex items-center gap-2.5 border-b border-zinc-800 px-3.5 py-2.5">
          <Search className="h-4 w-4 text-sky-400" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              searchAllProjects
                ? "Search all accessible projects, favourites, tables, views..."
                : "Search favourites, tables, views, routines, and datasets..."
            }
            className="flex-1 bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
          />
          {remoteSearching && (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-400" />
          )}
          <button
            type="button"
            role="switch"
            aria-checked={searchAllProjects}
            onClick={() => setSearchAllProjects(!searchAllProjects)}
            title="By default searches only Explorer projects. Toggle on to search across all accessible GCP projects."
            className="flex shrink-0 items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/70 px-2 py-1 text-[11px] text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100"
          >
            <span
              className={`relative inline-flex h-3.5 w-6 shrink-0 items-center rounded-full border transition-colors ${
                searchAllProjects
                  ? "border-sky-500/70 bg-sky-600"
                  : "border-zinc-700 bg-zinc-800"
              }`}
            >
              <span
                className={`inline-block h-2 w-2 rounded-full bg-white transition-transform ${
                  searchAllProjects ? "translate-x-3" : "translate-x-0.5"
                }`}
              />
            </span>
            <span className={searchAllProjects ? "font-medium text-sky-300" : ""}>
              All projects
            </span>
          </button>
          <button
            type="button"
            onClick={() => setQuickSearchOpen(false)}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {searchAllProjects && remoteNotice && (
          <div className="border-b border-amber-500/30 bg-amber-500/10 px-3.5 py-1.5 text-[11px] text-amber-300">
            {remoteNotice}
          </div>
        )}

        <div className="max-h-96 overflow-y-auto divide-y divide-zinc-900/70">
          {totalItems === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-xs text-zinc-500">
              {remoteSearching ? (
                <div className="flex items-center gap-2 text-zinc-400">
                  <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                  <span>Searching across all accessible projects...</span>
                </div>
              ) : (
                <>
                  <span>
                    {searchAllProjects
                      ? `No favourites, cached objects, or accessible project objects match "${query}".`
                      : `No favourites, Explorer objects, or discovered projects match "${query}".`}
                  </span>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {!searchAllProjects && query.trim().length >= 2 && (
                      <button
                        type="button"
                        onClick={() => setSearchAllProjects(true)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-sky-300 hover:bg-sky-500/20"
                      >
                        <Search className="h-3.5 w-3.5" />
                        Search across all projects
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setQuickSearchOpen(false);
                        setProjectPickerOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-sky-400 hover:border-zinc-700 hover:text-sky-300"
                    >
                      <FolderPlus className="h-3.5 w-3.5" />
                      Browse &amp; Add Projects
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <>
              {favouriteHits.length > 0 && (
                <>
                  <div className="bg-amber-500/10 px-3.5 py-1 text-[10px] font-semibold tracking-wider text-amber-300 uppercase">
                    Favourites
                  </div>
                  {favouriteHits.map(({ fav, folderPath }, fIdx) => {
                    const isSelected = fIdx === activeIndex;
                    const display = resolveFavouriteDisplay(fav);
                    const isQuery = fav.kind === "query";
                    const canPreview =
                      !isQuery &&
                      fav.kind !== "project" &&
                      fav.kind !== "dataset" &&
                      display.resolvedType !== "ROUTINE";

                    return (
                      <div
                        key={`fav:${fav.id}`}
                        onMouseEnter={() => setActiveIndex(fIdx)}
                        onClick={() => chooseFavourite(fav, false)}
                        className={`flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2 text-xs ${
                          isSelected ? "bg-sky-500/15" : "hover:bg-zinc-900/60"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <Star className="h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-400" />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="truncate font-medium text-zinc-100">
                                {display.primaryName}
                              </span>
                              <span className="rounded bg-zinc-900 px-1.5 py-0.2 text-[10px] text-zinc-400">
                                {display.resolvedType}
                              </span>
                              {folderPath && (
                                <span className="truncate rounded bg-indigo-500/15 px-1.5 py-0.2 text-[10px] text-indigo-300">
                                  {folderPath}
                                </span>
                              )}
                            </div>
                            <div className="truncate font-mono-code text-[11px] text-zinc-500">
                              {display.subtitle}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void navigator.clipboard.writeText(
                                display.backtickedId
                              );
                              showToast(
                                isQuery ? "Copied SQL" : "Copied ID",
                                "success"
                              );
                            }}
                            title={
                              isQuery ? "Copy SQL query" : "Copy backticked ID"
                            }
                            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </button>
                          {isQuery && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                chooseFavourite(fav, false);
                              }}
                              title="Open saved query in new tab"
                              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-sky-300"
                            >
                              <FilePlus2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {isQuery && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setQuickSearchOpen(false);
                                window.dispatchEvent(
                                  new CustomEvent("betterquery:insert-sql", {
                                    detail: display.insertText,
                                  })
                                );
                              }}
                              title="Insert SQL at cursor"
                              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                            >
                              <Code2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {canPreview && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                chooseFavourite(fav, true);
                              }}
                              title="Preview top 100 rows (Shift+Enter)"
                              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-emerald-300"
                            >
                              <Play className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </>
              )}
              {hits.length > 0 && favouriteHits.length > 0 && (
                <div className="bg-zinc-900/50 px-3.5 py-1 text-[10px] font-semibold tracking-wider text-zinc-400 uppercase">
                  Explorer Objects
                </div>
              )}
              {hits.map((hit, idx) => {
              const globalIdx = favouriteHits.length + idx;
              const isSelected = globalIdx === activeIndex;
              const isDataset = hit.resourceType === "DATASET";
              const favKind = isDataset
                ? "dataset"
                : mapResourceTypeToFavKind(hit.resourceType);

              return (
                <div
                  key={`${hit.resourceType}:${hit.fqn}`}
                  onMouseEnter={() => setActiveIndex(globalIdx)}
                  onClick={() => chooseHit(hit, false)}
                  className={`flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2 text-xs ${
                    isSelected ? "bg-sky-500/15" : "hover:bg-zinc-900/60"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <ResourceTypeIcon type={hit.resourceType} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-zinc-100">
                          {isDataset ? hit.datasetId : hit.resourceName}
                        </span>
                        <span className="rounded bg-zinc-900 px-1.5 py-0.2 text-[10px] text-zinc-400">
                          {hit.resourceType}
                        </span>
                      </div>
                      <div className="truncate font-mono-code text-[11px] text-zinc-500">
                        {hit.fqn}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {!configuredIds.has(hit.projectId) && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void addProjects([hit.projectId], true)
                            .then(() => {
                              showToast(
                                `Added ${hit.projectId} to Explorer`,
                                "success"
                              );
                            })
                            .catch((err) => {
                              showToast(
                                err instanceof Error ? err.message : String(err),
                                "error"
                              );
                            });
                        }}
                        title={`Add ${hit.projectId} to Explorer`}
                        className="inline-flex items-center gap-0.5 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300 hover:bg-sky-500/25"
                      >
                        <Plus className="h-2.5 w-2.5" />
                        Pin
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void navigator.clipboard.writeText(`\`${hit.fqn}\``);
                      }}
                      title="Copy backticked ID"
                      className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    {!isDataset && hit.resourceType !== "ROUTINE" && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          chooseHit(hit, true);
                        }}
                        title="Preview top 100 rows (Shift+Enter)"
                        className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-emerald-300"
                      >
                        <Play className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={async (e) => {
                        e.stopPropagation();
                        const starred = await tauriApi.favouritesToggle({
                          kind: favKind,
                          projectId: hit.projectId,
                          datasetId: hit.datasetId,
                          resourceName: isDataset ? null : hit.resourceName,
                        });
                        setHits((prev) =>
                          prev.map((h) =>
                            h.fqn === hit.fqn && h.resourceType === hit.resourceType
                              ? { ...h, isFavourite: starred }
                              : h
                          )
                        );
                        void toggleFavourite;
                        await useExplorerStore.getState().loadFavourites();
                      }}
                      title="Toggle favourite"
                      className={`rounded p-1 hover:bg-zinc-800 ${
                        hit.isFavourite ? "text-amber-400" : "text-zinc-400"
                      }`}
                    >
                      <Star
                        className={`h-3.5 w-3.5 ${
                          hit.isFavourite ? "fill-amber-400" : ""
                        }`}
                      />
                    </button>
                  </div>
                </div>
              );
            })}
              {unaddedProjects.length > 0 && (
                <>
                  <div className="bg-zinc-900/50 px-3.5 py-1 text-[10px] font-semibold tracking-wider text-zinc-400 uppercase">
                    Other Accessible Projects (Press Enter to Add &amp; Explore)
                  </div>
                  {unaddedProjects.map((proj, pIdx) => {
                    const globalIdx = favouriteHits.length + hits.length + pIdx;
                    const isSelected = globalIdx === activeIndex;
                    return (
                      <div
                        key={`discovered:${proj.projectId}`}
                        onMouseEnter={() => setActiveIndex(globalIdx)}
                        onClick={() => void chooseUnaddedProject(proj)}
                        className={`flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2 text-xs ${
                          isSelected ? "bg-sky-500/15" : "hover:bg-zinc-900/60"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <Database className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="truncate font-mono-code font-medium text-zinc-100">
                                {proj.projectId}
                              </span>
                              <span className="rounded bg-zinc-900 px-1.5 py-0.2 text-[10px] text-zinc-400">
                                PROJECT
                              </span>
                            </div>
                            {proj.friendlyName &&
                              proj.friendlyName !== proj.projectId && (
                                <div className="truncate text-[11px] text-zinc-500">
                                  {proj.friendlyName}
                                </div>
                              )}
                          </div>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1 rounded bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-300">
                          <Plus className="h-3 w-3" />
                          Add &amp; Explore
                        </span>
                      </div>
                    );
                  })}
                </>
              )}
            </>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-zinc-800 bg-zinc-900/40 px-3.5 py-1.5 text-[11px] text-zinc-500">
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1">
              <CornerDownLeft className="h-3 w-3" /> Insert &amp; Inspect
            </span>
            <span>Shift+Enter: Preview 100 rows</span>
          </div>
          <span>Esc to close</span>
        </div>
      </div>
    </div>
  );
}
