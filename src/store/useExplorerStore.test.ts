import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tauriApi } from "../lib/tauri-api";
import type { AllProjectsSearchResponse, SearchHit } from "../types/ipc";
import { useExplorerStore } from "./useExplorerStore";

vi.mock("../lib/tauri-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/tauri-api")>();
  return {
    ...actual,
    tauriApi: {
      ...actual.tauriApi,
      explorerSearchResources: vi.fn(),
      explorerSearchAllProjects: vi.fn(),
      explorerDiscoverProjects: vi.fn().mockResolvedValue([]),
      explorerListProjects: vi.fn().mockResolvedValue([]),
    },
  };
});

function makeHit(projectId: string, table: string): SearchHit {
  return {
    fqn: `${projectId}.core.${table}`,
    projectId,
    datasetId: "core",
    resourceName: table,
    resourceType: "TABLE",
    description: null,
    isFavourite: false,
    score: 100,
  };
}

describe("useExplorerStore searchAllProjects", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    useExplorerStore.setState({
      projects: [],
      discoveredProjects: [{ projectId: "existing-p", friendlyName: null, numericId: null, discoveredAt: 0 }],
      discoveringProjects: false,
      sidebarFilter: "",
      sidebarSearchHits: [],
      searchAllProjects: false,
      sidebarSearchingRemote: false,
      sidebarSearchNotice: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("defaults searchAllProjects to false and queries only local explorer resources", async () => {
    const localHits = [makeHit("starred-proj", "orders")];
    vi.mocked(tauriApi.explorerSearchResources).mockResolvedValue(localHits);

    expect(useExplorerStore.getState().searchAllProjects).toBe(false);

    await useExplorerStore.getState().setSidebarFilter("orders");
    await vi.runAllTimersAsync();

    expect(tauriApi.explorerSearchResources).toHaveBeenCalledWith("orders", 150);
    expect(tauriApi.explorerSearchAllProjects).not.toHaveBeenCalled();
    expect(useExplorerStore.getState().sidebarSearchHits).toEqual(localHits);
    expect(useExplorerStore.getState().sidebarSearchingRemote).toBe(false);
  });

  it("runs debounced remote search when searchAllProjects is enabled and surfaces notices", async () => {
    const localHits = [makeHit("starred-proj", "orders")];
    const remoteRes: AllProjectsSearchResponse = {
      hits: [makeHit("starred-proj", "orders"), makeHit("other-proj", "orders_v2")],
      source: "dataplex",
      notice: "Showing cached results.",
    };
    vi.mocked(tauriApi.explorerSearchResources).mockResolvedValue(localHits);
    vi.mocked(tauriApi.explorerSearchAllProjects).mockResolvedValue(remoteRes);

    useExplorerStore.getState().setSearchAllProjects(true);
    await useExplorerStore.getState().setSidebarFilter("orders");

    expect(useExplorerStore.getState().sidebarSearchingRemote).toBe(true);
    expect(useExplorerStore.getState().sidebarSearchHits).toEqual(localHits);

    await vi.advanceTimersByTimeAsync(300);

    expect(tauriApi.explorerSearchAllProjects).toHaveBeenCalledWith("orders", 150);
    expect(useExplorerStore.getState().sidebarSearchHits).toEqual(remoteRes.hits);
    expect(useExplorerStore.getState().sidebarSearchingRemote).toBe(false);
    expect(useExplorerStore.getState().sidebarSearchNotice).toBe("Showing cached results.");
  });

  it("ignores stale remote results after toggling searchAllProjects back off", async () => {
    const localHits = [makeHit("starred-proj", "orders")];
    let resolveRemote!: (val: AllProjectsSearchResponse) => void;
    const pendingRemote = new Promise<AllProjectsSearchResponse>((resolve) => {
      resolveRemote = resolve;
    });

    vi.mocked(tauriApi.explorerSearchResources).mockResolvedValue(localHits);
    vi.mocked(tauriApi.explorerSearchAllProjects).mockReturnValueOnce(pendingRemote);

    useExplorerStore.getState().setSearchAllProjects(true);
    await useExplorerStore.getState().setSidebarFilter("orders");
    await vi.advanceTimersByTimeAsync(300);

    expect(tauriApi.explorerSearchAllProjects).toHaveBeenCalledTimes(1);

    useExplorerStore.getState().setSearchAllProjects(false);
    await vi.runAllTimersAsync();

    resolveRemote({
      hits: [makeHit("other-proj", "should_be_ignored")],
      source: "dataplex",
      notice: null,
    });
    await Promise.resolve();

    expect(useExplorerStore.getState().searchAllProjects).toBe(false);
    expect(useExplorerStore.getState().sidebarSearchHits).toEqual(localHits);
    expect(useExplorerStore.getState().sidebarSearchingRemote).toBe(false);
  });
});
