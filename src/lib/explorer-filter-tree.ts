import type { SearchHit } from "../types/ipc";

export type FilteredTreeRow =
  | {
      kind: "filtered_project";
      projectId: string;
      matchCount: number;
      collapsed: boolean;
    }
  | {
      kind: "filtered_dataset";
      projectId: string;
      datasetId: string;
      matchCount: number;
      collapsed: boolean;
    }
  | {
      kind: "filtered_resource";
      hit: SearchHit;
    };

export function buildFilteredTreeRows(
  hits: SearchHit[],
  collapsedGroups: Record<string, boolean>,
  extraProjectIds: string[] = []
): FilteredTreeRow[] {
  if (hits.length === 0 && extraProjectIds.length === 0) return [];

  const projectMap = new Map<
    string,
    {
      datasets: Map<string, SearchHit[]>;
      totalMatches: number;
    }
  >();

  for (const hit of hits) {
    let projBucket = projectMap.get(hit.projectId);
    if (!projBucket) {
      projBucket = { datasets: new Map(), totalMatches: 0 };
      projectMap.set(hit.projectId, projBucket);
    }

    let dsHits = projBucket.datasets.get(hit.datasetId);
    if (!dsHits) {
      dsHits = [];
      projBucket.datasets.set(hit.datasetId, dsHits);
    }

    if (hit.resourceType !== "DATASET") {
      dsHits.push(hit);
      projBucket.totalMatches += 1;
    } else if (dsHits.length === 0) {
      // Dataset itself matched even if no child resource matched
      projBucket.totalMatches += 1;
    }
  }

  for (const rawPid of extraProjectIds) {
    const pid = rawPid.trim();
    if (pid && !projectMap.has(pid)) {
      projectMap.set(pid, { datasets: new Map(), totalMatches: 0 });
    }
  }

  if (projectMap.size === 0) return [];

  const rows: FilteredTreeRow[] = [];
  const sortedProjects = Array.from(projectMap.keys()).sort((a, b) =>
    a.localeCompare(b)
  );

  for (const projectId of sortedProjects) {
    const projBucket = projectMap.get(projectId)!;
    const projKey = `p:${projectId}`;
    const projCollapsed = Boolean(collapsedGroups[projKey]);

    rows.push({
      kind: "filtered_project",
      projectId,
      matchCount: projBucket.totalMatches,
      collapsed: projCollapsed,
    });

    if (projCollapsed) continue;

    const sortedDatasets = Array.from(projBucket.datasets.keys()).sort((a, b) =>
      a.localeCompare(b)
    );

    for (const datasetId of sortedDatasets) {
      const dsHits = projBucket.datasets.get(datasetId)!;
      const dsKey = `d:${projectId}.${datasetId}`;
      const dsCollapsed = Boolean(collapsedGroups[dsKey]);

      rows.push({
        kind: "filtered_dataset",
        projectId,
        datasetId,
        matchCount: dsHits.length,
        collapsed: dsCollapsed,
      });

      if (dsCollapsed) continue;

      const sortedResources = [...dsHits].sort((a, b) =>
        a.resourceName.localeCompare(b.resourceName)
      );
      for (const hit of sortedResources) {
        rows.push({
          kind: "filtered_resource",
          hit,
        });
      }
    }
  }

  return rows;
}
