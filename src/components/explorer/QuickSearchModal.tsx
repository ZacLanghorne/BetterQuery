import { Copy, CornerDownLeft, Play, Search, Star, X } from "lucide-react";
import { useEffect, useState } from "react";
import { tauriApi } from "../../lib/tauri-api";
import {
  mapResourceTypeToFavKind,
  useExplorerStore,
} from "../../store/useExplorerStore";
import type { SearchHit } from "../../types/ipc";
import { ResourceTypeIcon } from "./ResourceTree";

export function QuickSearchModal() {
  const {
    quickSearchOpen,
    setQuickSearchOpen,
    selectResource,
    previewResource,
    toggleFavourite,
  } = useExplorerStore();

  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (!quickSearchOpen) return;
    setQuery("");
    setActiveIndex(0);
    void tauriApi.explorerSearchResources("", 60).then(setHits).catch(() => {});
  }, [quickSearchOpen]);

  useEffect(() => {
    if (!quickSearchOpen) return;
    let cancelled = false;
    void tauriApi
      .explorerSearchResources(query, 60)
      .then((res) => {
        if (!cancelled) {
          setHits(res);
          setActiveIndex(0);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [query, quickSearchOpen]);

  if (!quickSearchOpen) return null;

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
      setActiveIndex((i) => Math.min(i + 1, Math.max(0, hits.length - 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter" && hits[activeIndex]) {
      e.preventDefault();
      chooseHit(hits[activeIndex], e.shiftKey);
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
            placeholder="Search tables, views, routines, and datasets across all projects..."
            className="flex-1 bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setQuickSearchOpen(false)}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-96 overflow-y-auto divide-y divide-zinc-900/70">
          {hits.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-zinc-500">
              No cached objects match &quot;{query}&quot;. Refresh metadata in the Explorer to index projects.
            </div>
          ) : (
            hits.map((hit, idx) => {
              const isSelected = idx === activeIndex;
              const isDataset = hit.resourceType === "DATASET";
              const favKind = isDataset
                ? "dataset"
                : mapResourceTypeToFavKind(hit.resourceType);

              return (
                <div
                  key={`${hit.resourceType}:${hit.fqn}`}
                  onMouseEnter={() => setActiveIndex(idx)}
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
            })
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
