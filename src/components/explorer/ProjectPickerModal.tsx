import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Check,
  Database,
  FolderPlus,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  filterDiscoveredProjects,
  parseProjectIdList,
  type ProjectPickerFilterMode,
} from "../../lib/project-picker";
import { useAuthStore } from "../../store/useAuthStore";
import { useExplorerStore } from "../../store/useExplorerStore";
import { useToastStore } from "../../store/useToastStore";

const ROW_HEIGHT = 44;

export function ProjectPickerModal() {
  const {
    projectPickerOpen,
    setProjectPickerOpen,
    projects,
    discoveredProjects,
    discoveringProjects,
    discoverProjectsError,
    discoverProjects,
    addProjects,
    removeProject,
  } = useExplorerStore();
  const { profile } = useAuthStore();
  const { showToast } = useToastStore();

  const [tab, setTab] = useState<"browse" | "manual">("browse");
  const [search, setSearch] = useState("");
  const [filterMode, setFilterMode] =
    useState<ProjectPickerFilterMode>("all");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [manualInput, setManualInput] = useState("");
  const [syncImmediately, setSyncImmediately] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!projectPickerOpen) return;
    setSelectedIds(new Set());
    setManualInput("");
    setActionError(null);
    setSyncImmediately(true);
    if (discoveredProjects.length === 0 && !discoveringProjects) {
      void discoverProjects();
    }
  }, [projectPickerOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!projectPickerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setProjectPickerOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [projectPickerOpen, setProjectPickerOpen]);

  const billingProjectId = profile?.billingProjectId?.trim() ?? "";

  const configuredIds = useMemo(() => {
    const set = new Set<string>();
    if (billingProjectId) set.add(billingProjectId);
    for (const p of profile?.visibleProjects ?? []) {
      const clean = p.trim();
      if (clean) set.add(clean);
    }
    for (const p of projects) {
      set.add(p.projectId);
    }
    return set;
  }, [billingProjectId, profile?.visibleProjects, projects]);

  const filteredProjects = useMemo(
    () =>
      filterDiscoveredProjects(
        discoveredProjects,
        search,
        configuredIds,
        filterMode
      ),
    [discoveredProjects, search, configuredIds, filterMode]
  );

  const matchingUnadded = useMemo(
    () => filteredProjects.filter((p) => !configuredIds.has(p.projectId)),
    [filteredProjects, configuredIds]
  );

  const parsedManualIds = useMemo(
    () => parseProjectIdList(manualInput),
    [manualInput]
  );
  const newManualIds = useMemo(
    () => parsedManualIds.filter((id) => !configuredIds.has(id)),
    [parsedManualIds, configuredIds]
  );

  const virtualizer = useVirtualizer({
    count: filteredProjects.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
  });

  if (!projectPickerOpen) return null;

  const toggleSelected = (projectId: string) => {
    if (configuredIds.has(projectId)) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) {
        next.delete(projectId);
      } else {
        next.add(projectId);
        if (next.size > 10 && prev.size <= 10) {
          setSyncImmediately(false);
        }
      }
      return next;
    });
  };

  const handleSelectMatching = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const p of matchingUnadded) {
        next.add(p.projectId);
      }
      if (next.size > 10) {
        setSyncImmediately(false);
      }
      return next;
    });
  };

  const handleAddSelected = async (ids: string[]) => {
    if (ids.length === 0) return;
    setSubmitting(true);
    setActionError(null);
    try {
      await addProjects(ids, syncImmediately);
      showToast(
        syncImmediately
          ? `Added ${ids.length} project${ids.length === 1 ? "" : "s"} & started metadata sync`
          : `Added ${ids.length} project${ids.length === 1 ? "" : "s"} (expand any project to load datasets)`,
        "success"
      );
      setProjectPickerOpen(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemoveOne = async (projectId: string) => {
    setActionError(null);
    try {
      await removeProject(projectId);
      showToast(`Removed ${projectId} from Explorer`, "success");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const activeSelectionCount =
    tab === "browse" ? selectedIds.size : newManualIds.length;

  return (
    <div
      onClick={() => setProjectPickerOpen(false)}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-500/15 text-sky-400">
              <FolderPlus className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                Add &amp; Manage GCP Projects
              </h2>
              <p className="text-xs text-zinc-400">
                Discover accessible BigQuery projects or paste project IDs in bulk.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setProjectPickerOpen(false)}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-950 px-5">
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => setTab("browse")}
              className={`border-b-2 px-3 py-2 text-xs font-medium transition ${
                tab === "browse"
                  ? "border-sky-500 text-zinc-100"
                  : "border-transparent text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Browse Accessible Projects ({discoveredProjects.length})
            </button>
            <button
              type="button"
              onClick={() => setTab("manual")}
              className={`border-b-2 px-3 py-2 text-xs font-medium transition ${
                tab === "manual"
                  ? "border-sky-500 text-zinc-100"
                  : "border-transparent text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Add by ID / Bulk Paste
            </button>
          </div>
          <span className="text-[11px] text-zinc-500">
            {configuredIds.size} in Explorer
          </span>
        </div>

        {/* Body */}
        {tab === "browse" ? (
          <div className="flex min-h-0 flex-1 flex-col">
            {/* Search & Filter Toolbar */}
            <div className="space-y-2 border-b border-zinc-800 px-4 py-3">
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-zinc-500" />
                  <input
                    type="text"
                    autoFocus
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter across all discovered projects by ID or name..."
                    className="w-full rounded-md border border-zinc-800 bg-zinc-900 py-1.5 pr-7 pl-8 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-sky-500 focus:outline-none"
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch("")}
                      className="absolute top-1.5 right-1.5 rounded p-0.5 text-zinc-500 hover:text-zinc-200"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => void discoverProjects()}
                  disabled={discoveringProjects}
                  title="Re-fetch accessible projects from Google BigQuery"
                  className="flex shrink-0 items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      discoveringProjects ? "animate-spin text-sky-400" : ""
                    }`}
                  />
                  <span>{discoveringProjects ? "Discovering..." : "Refresh List"}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="inline-flex rounded-md border border-zinc-800 bg-zinc-900 p-0.5">
                  {(
                    [
                      { id: "all", label: "All" },
                      { id: "unadded", label: "Not Added" },
                      { id: "added", label: "In Explorer" },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setFilterMode(m.id)}
                      className={`rounded px-2 py-0.5 font-medium transition ${
                        filterMode === m.id
                          ? "bg-sky-600 text-white"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2 text-zinc-400">
                  <span>{filteredProjects.length} shown</span>
                  {matchingUnadded.length > 0 && (
                    <button
                      type="button"
                      onClick={handleSelectMatching}
                      className="text-sky-400 hover:text-sky-300"
                    >
                      Select matching ({matchingUnadded.length})
                    </button>
                  )}
                  {selectedIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedIds(new Set())}
                      className="text-zinc-400 hover:text-zinc-200"
                    >
                      Clear ({selectedIds.size})
                    </button>
                  )}
                </div>
              </div>

              {discoverProjectsError && (
                <div className="flex items-start gap-2 rounded-md border border-rose-500/30 bg-rose-500/10 p-2 text-xs text-rose-300">
                  <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{discoverProjectsError}</span>
                </div>
              )}
            </div>

            {/* Virtualized List */}
            <div ref={listRef} className="min-h-64 flex-1 overflow-y-auto">
              {discoveringProjects && discoveredProjects.length === 0 ? (
                <div className="flex h-64 flex-col items-center justify-center gap-2 text-xs text-zinc-400">
                  <Loader2 className="h-5 w-5 animate-spin text-sky-400" />
                  <span>Listing accessible GCP projects from BigQuery...</span>
                </div>
              ) : filteredProjects.length === 0 ? (
                <div className="flex h-64 flex-col items-center justify-center gap-2 px-6 text-center text-xs text-zinc-500">
                  <p>
                    {discoveredProjects.length === 0
                      ? "No projects were returned by BigQuery. Check your connection or add shared project IDs manually via the Add by ID tab."
                      : `No projects match "${search}" in this view.`}
                  </p>
                  {search && (
                    <button
                      type="button"
                      onClick={() => {
                        setManualInput(search.trim());
                        setTab("manual");
                      }}
                      className="rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-sky-400 hover:border-zinc-700"
                    >
                      Add &quot;{search.trim()}&quot; manually
                    </button>
                  )}
                </div>
              ) : (
                <div
                  style={{
                    height: `${virtualizer.getTotalSize()}px`,
                    position: "relative",
                    width: "100%",
                  }}
                >
                  {virtualizer.getVirtualItems().map((vItem) => {
                    const proj = filteredProjects[vItem.index];
                    const isConfigured = configuredIds.has(proj.projectId);
                    const isBilling = proj.projectId === billingProjectId;
                    const isChecked =
                      isConfigured || selectedIds.has(proj.projectId);

                    return (
                      <div
                        key={proj.projectId}
                        onClick={() => toggleSelected(proj.projectId)}
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          width: "100%",
                          height: `${vItem.size}px`,
                          transform: `translateY(${vItem.start}px)`,
                        }}
                        className={`flex items-center justify-between gap-3 border-b border-zinc-900 px-4 text-xs transition ${
                          isConfigured
                            ? "bg-zinc-900/30 text-zinc-300"
                            : isChecked
                              ? "cursor-pointer bg-sky-500/10 text-zinc-100"
                              : "cursor-pointer text-zinc-200 hover:bg-zinc-900/60"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span
                            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                              isConfigured
                                ? "border-emerald-500/50 bg-emerald-500/20 text-emerald-300"
                                : isChecked
                                  ? "border-sky-500 bg-sky-600 text-white"
                                  : "border-zinc-700 bg-zinc-900"
                            }`}
                          >
                            {isChecked && <Check className="h-3 w-3" />}
                          </span>
                          <Database className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                          <div className="min-w-0">
                            <div className="truncate font-mono-code text-xs font-medium">
                              {proj.projectId}
                            </div>
                            {proj.friendlyName &&
                              proj.friendlyName !== proj.projectId && (
                                <div className="truncate text-[11px] text-zinc-500">
                                  {proj.friendlyName}
                                </div>
                              )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {isBilling ? (
                            <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                              Billing
                            </span>
                          ) : isConfigured ? (
                            <>
                              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                                In Explorer
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleRemoveOne(proj.projectId);
                                }}
                                title="Remove project from Explorer"
                                className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-rose-300"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-1 flex-col gap-3 p-5 text-xs">
            <div>
              <label className="mb-1.5 block font-medium text-zinc-300">
                Project IDs (comma, space, or newline separated)
              </label>
              <textarea
                rows={7}
                autoFocus
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                placeholder={"bigquery-public-data\nmy-team-analytics\nclient-shared-dwh"}
                className="w-full rounded-md border border-zinc-800 bg-zinc-900 p-3 font-mono-code text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
              />
              <p className="mt-1.5 text-[11px] text-zinc-500">
                Useful for public or cross-organization projects where you have dataset-level access without `projects.list` visibility.
              </p>
            </div>

            {parsedManualIds.length > 0 && (
              <div className="rounded-md border border-zinc-800 bg-zinc-900/50 p-3 text-[11px] text-zinc-300">
                Detected{" "}
                <span className="font-semibold text-zinc-100">
                  {parsedManualIds.length}
                </span>{" "}
                project ID{parsedManualIds.length === 1 ? "" : "s"} (
                <span className="text-sky-300">{newManualIds.length} new</span>,{" "}
                {parsedManualIds.length - newManualIds.length} already in Explorer).
              </div>
            )}
          </div>
        )}

        {actionError && (
          <div className="mx-5 mb-2 flex items-start gap-2 rounded-md border border-rose-500/30 bg-rose-500/10 p-2 text-xs text-rose-300">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{actionError}</span>
          </div>
        )}

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800 bg-zinc-950 px-5 py-3">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300 select-none">
            <input
              type="checkbox"
              checked={syncImmediately}
              onChange={(e) => setSyncImmediately(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-900 accent-sky-600"
            />
            <span>Sync metadata immediately after adding</span>
          </label>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setProjectPickerOpen(false)}
              className="rounded-md px-3 py-1.5 text-xs text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
            >
              Close
            </button>
            <button
              type="button"
              disabled={submitting || activeSelectionCount === 0}
              onClick={() =>
                void handleAddSelected(
                  tab === "browse" ? Array.from(selectedIds) : newManualIds
                )
              }
              className="rounded-md bg-sky-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {submitting
                ? "Adding..."
                : activeSelectionCount > 0
                  ? `Add ${activeSelectionCount} Project${activeSelectionCount === 1 ? "" : "s"}`
                  : "Add Projects"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
