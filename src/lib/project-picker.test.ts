import { describe, expect, it } from "vitest";
import type { DiscoveredProject } from "../types/ipc";
import {
  filterDiscoveredProjects,
  parseProjectIdList,
} from "./project-picker";

const SAMPLE: DiscoveredProject[] = [
  {
    projectId: "core-analytics-prod",
    friendlyName: "Analytics Production",
    numericId: "1",
    discoveredAt: 100,
  },
  {
    projectId: "analytics-staging",
    friendlyName: "Staging Environment",
    numericId: "2",
    discoveredAt: 100,
  },
  {
    projectId: "finance-dwh",
    friendlyName: "Finance Analytics Hub",
    numericId: "3",
    discoveredAt: 100,
  },
];

describe("project-picker helpers", () => {
  it("parses comma, whitespace, newline, and backticked project lists", () => {
    expect(
      parseProjectIdList(
        "`proj-a`, proj-b\nproj-c; `proj-a`  \r\n  bigquery-public-data "
      )
    ).toEqual(["proj-a", "proj-b", "proj-c", "bigquery-public-data"]);
  });

  it("filters by mode and multi-token search with prefix ranking", () => {
    const configured = new Set(["core-analytics-prod"]);

    const unaddedAll = filterDiscoveredProjects(
      SAMPLE,
      "",
      configured,
      "unadded"
    );
    expect(unaddedAll.map((p) => p.projectId)).toEqual([
      "analytics-staging",
      "finance-dwh",
    ]);

    const addedOnly = filterDiscoveredProjects(SAMPLE, "", configured, "added");
    expect(addedOnly.map((p) => p.projectId)).toEqual(["core-analytics-prod"]);

    // Prefix match on projectId ("analytics-staging") ranks ahead of substring matches
    const ranked = filterDiscoveredProjects(
      SAMPLE,
      "analytics",
      configured,
      "all"
    );
    expect(ranked.map((p) => p.projectId)).toEqual([
      "analytics-staging",
      "core-analytics-prod",
      "finance-dwh",
    ]);

    // Multi-token match across projectId + friendlyName
    const multiToken = filterDiscoveredProjects(
      SAMPLE,
      "finance hub",
      configured,
      "all"
    );
    expect(multiToken.map((p) => p.projectId)).toEqual(["finance-dwh"]);
  });
});
