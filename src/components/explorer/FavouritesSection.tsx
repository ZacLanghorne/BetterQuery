import {
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  Eye,
  Folder,
  FunctionSquare,
  Play,
  Star,
  Table2,
} from "lucide-react";
import { useState } from "react";
import { useExplorerStore } from "../../store/useExplorerStore";
import type { FavouriteItem } from "../../types/ipc";

function formatBacktickedId(fav: FavouriteItem): string {
  if (fav.resourceName && fav.datasetId) {
    return `\`${fav.projectId}.${fav.datasetId}.${fav.resourceName}\``;
  }
  if (fav.datasetId) {
    return `\`${fav.projectId}.${fav.datasetId}\``;
  }
  return `\`${fav.projectId}\``;
}

function FavouriteIcon({ kind }: { kind: string }) {
  switch (kind) {
    case "project":
      return <Database className="h-3.5 w-3.5 shrink-0 text-sky-400" />;
    case "dataset":
      return <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400" />;
    case "view":
      return <Eye className="h-3.5 w-3.5 shrink-0 text-violet-400" />;
    case "routine":
      return <FunctionSquare className="h-3.5 w-3.5 shrink-0 text-pink-400" />;
    default:
      return <Table2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />;
  }
}

export function FavouritesSection() {
  const { favourites, toggleFavourite, selectResource, previewResource } =
    useExplorerStore();
  const [collapsed, setCollapsed] = useState(false);

  const handleCopyId = async (fav: FavouriteItem) => {
    await navigator.clipboard.writeText(formatBacktickedId(fav));
  };

  return (
    <div className="border-b border-zinc-800">
      <button
        type="button"
        onClick={() => setCollapsed((c) => !c)}
        className="flex w-full items-center justify-between px-2.5 py-1.5 text-[11px] font-semibold tracking-wider text-zinc-400 uppercase hover:bg-zinc-900/60"
      >
        <span className="flex items-center gap-1.5">
          {collapsed ? (
            <ChevronRight className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
          <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
          <span>Favourites</span>
        </span>
        <span className="rounded bg-zinc-900 px-1.5 py-0.2 text-[10px] font-normal text-zinc-500">
          {favourites.length}
        </span>
      </button>

      {!collapsed && (
        <div className="max-h-44 overflow-y-auto pb-1">
          {favourites.length === 0 ? (
            <div className="px-3 py-2 text-[11px] text-zinc-600">
              Star any project, dataset, or table to pin it here.
            </div>
          ) : (
            favourites.map((fav) => {
              const display =
                fav.resourceName ?? fav.datasetId ?? fav.projectId;
              const sub = fav.resourceName
                ? `${fav.projectId}.${fav.datasetId}`
                : fav.datasetId
                  ? fav.projectId
                  : "project";
              const isResource = Boolean(fav.resourceName && fav.datasetId);
              const mappedResourceType =
                fav.kind === "view"
                  ? "VIEW"
                  : fav.kind === "routine"
                    ? "ROUTINE"
                    : "TABLE";

              return (
                <div
                  key={fav.id}
                  onClick={() => {
                    if (isResource) {
                      void selectResource({
                        projectId: fav.projectId,
                        datasetId: fav.datasetId!,
                        resourceName: fav.resourceName!,
                        resourceType: mappedResourceType,
                      });
                    }
                  }}
                  className="group flex cursor-pointer items-center justify-between gap-1.5 px-3 py-1 text-xs hover:bg-zinc-900/70"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <FavouriteIcon kind={fav.kind} />
                    <div className="min-w-0">
                      <div className="truncate text-zinc-200">{display}</div>
                      <div className="truncate text-[10px] text-zinc-500">
                        {sub}
                      </div>
                    </div>
                  </div>

                  <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleCopyId(fav);
                      }}
                      title="Copy backticked ID"
                      className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      <Copy className="h-3 w-3" />
                    </button>
                    {isResource && mappedResourceType !== "ROUTINE" && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void previewResource({
                            projectId: fav.projectId,
                            datasetId: fav.datasetId!,
                            resourceName: fav.resourceName!,
                            resourceType: mappedResourceType,
                          });
                        }}
                        title="Preview top 100 rows"
                        className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-emerald-300"
                      >
                        <Play className="h-3 w-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void toggleFavourite({
                          kind: fav.kind as "project" | "dataset" | "table" | "view" | "routine",
                          projectId: fav.projectId,
                          datasetId: fav.datasetId,
                          resourceName: fav.resourceName,
                        });
                      }}
                      title="Remove favourite"
                      className="rounded p-1 text-amber-400 hover:bg-zinc-800"
                    >
                      <Star className="h-3 w-3 fill-amber-400" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
