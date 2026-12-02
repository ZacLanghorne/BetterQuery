import { Copy, Loader2, Play, RefreshCw, Star, X } from "lucide-react";
import { useMemo, useState } from "react";
import { formatBytes } from "../../lib/format";
import {
  mapResourceTypeToFavKind,
  useExplorerStore,
} from "../../store/useExplorerStore";

export function SchemaPreviewPanel() {
  const {
    selectedResource,
    schemaDetail,
    schemaLoading,
    schemaError,
    favourites,
    selectResource,
    clearSelectedResource,
    toggleFavourite,
    previewResource,
  } = useExplorerStore();

  const [colFilter, setColFilter] = useState("");

  const isFav = useMemo(() => {
    if (!selectedResource) return false;
    return favourites.some(
      (f) =>
        f.projectId === selectedResource.projectId &&
        f.datasetId === selectedResource.datasetId &&
        f.resourceName === selectedResource.resourceName
    );
  }, [favourites, selectedResource]);

  const filteredCols = useMemo(() => {
    const cols = schemaDetail?.columns ?? [];
    const q = colFilter.trim().toLowerCase();
    if (!q) return cols;
    return cols.filter(
      (c) =>
        c.columnPath.toLowerCase().includes(q) ||
        c.dataType.toLowerCase().includes(q)
    );
  }, [schemaDetail, colFilter]);

  if (!selectedResource) return null;

  const fqn = `\`${selectedResource.projectId}.${selectedResource.datasetId}.${selectedResource.resourceName}\``;

  return (
    <div className="flex h-64 shrink-0 flex-col border-t border-zinc-800 bg-zinc-950">
      <div className="flex items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/50 px-2.5 py-1.5">
        <div className="min-w-0">
          <div className="truncate text-xs font-semibold text-zinc-100">
            {selectedResource.resourceName}
          </div>
          <div className="truncate text-[10px] text-zinc-500">
            {selectedResource.projectId}.{selectedResource.datasetId}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => void navigator.clipboard.writeText(fqn)}
            title="Copy backticked ID"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
          {selectedResource.resourceType !== "ROUTINE" && (
            <button
              type="button"
              onClick={() => void previewResource(selectedResource)}
              title="Preview top 100 rows"
              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-emerald-300"
            >
              <Play className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => void selectResource(selectedResource, true)}
            title="Refresh schema from BigQuery"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${schemaLoading ? "animate-spin" : ""}`}
            />
          </button>
          <button
            type="button"
            onClick={() =>
              void toggleFavourite({
                kind: mapResourceTypeToFavKind(selectedResource.resourceType),
                projectId: selectedResource.projectId,
                datasetId: selectedResource.datasetId,
                resourceName: selectedResource.resourceName,
              })
            }
            title="Star item"
            className={`rounded p-1 hover:bg-zinc-800 ${
              isFav ? "text-amber-400" : "text-zinc-400"
            }`}
          >
            <Star className={`h-3.5 w-3.5 ${isFav ? "fill-amber-400" : ""}`} />
          </button>
          <button
            type="button"
            onClick={clearSelectedResource}
            title="Close schema preview"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {schemaDetail && (
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-900 px-2.5 py-1 text-[10px] text-zinc-400">
          <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-zinc-300">
            {schemaDetail.resource.resourceType}
          </span>
          {schemaDetail.resource.numRows !== null && (
            <span>{schemaDetail.resource.numRows.toLocaleString()} rows</span>
          )}
          {schemaDetail.resource.numBytes !== null && (
            <span>{formatBytes(schemaDetail.resource.numBytes)}</span>
          )}
          {schemaDetail.resource.partitioningInfo && (
            <span className="text-sky-300">
              Part: {schemaDetail.resource.partitioningInfo}
            </span>
          )}
          {schemaDetail.resource.clusteringFields.length > 0 && (
            <span className="text-violet-300">
              Cluster: {schemaDetail.resource.clusteringFields.join(", ")}
            </span>
          )}
        </div>
      )}

      {schemaDetail && schemaDetail.columns.length > 8 && (
        <div className="border-b border-zinc-900 px-2 py-1">
          <input
            type="text"
            value={colFilter}
            onChange={(e) => setColFilter(e.target.value)}
            placeholder="Filter columns..."
            className="w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
          />
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto">
        {schemaLoading && !schemaDetail ? (
          <div className="flex h-full items-center justify-center gap-1.5 text-xs text-zinc-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>Loading schema...</span>
          </div>
        ) : schemaError ? (
          <div className="p-3 text-xs text-rose-400">{schemaError}</div>
        ) : filteredCols.length === 0 ? (
          <div className="p-3 text-xs text-zinc-500">No columns found.</div>
        ) : (
          <div className="divide-y divide-zinc-900/80 font-mono-code text-[11px]">
            {filteredCols.map((col) => (
              <div
                key={col.columnPath}
                className="flex items-center justify-between gap-2 px-2.5 py-1 hover:bg-zinc-900/50"
              >
                <span className="truncate text-zinc-200">{col.columnPath}</span>
                <span className="shrink-0 text-[10px] text-zinc-400">
                  {col.mode === "REPEATED" ? `ARRAY<${col.dataType}>` : col.dataType}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
