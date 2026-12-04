import type { DiscoveredProject } from "../types/ipc";

export type ProjectPickerFilterMode = "all" | "unadded" | "added";

export function parseProjectIdList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\s,;]+/)) {
    const clean = part.trim().replace(/^`+|`+$/g, "");
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function filterDiscoveredProjects(
  projects: readonly DiscoveredProject[],
  query: string,
  configuredIds: ReadonlySet<string>,
  mode: ProjectPickerFilterMode
): DiscoveredProject[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const filtered = projects.filter((proj) => {
    const isAdded = configuredIds.has(proj.projectId);
    if (mode === "unadded" && isAdded) return false;
    if (mode === "added" && !isAdded) return false;
    if (tokens.length === 0) return true;

    const hay = `${proj.projectId} ${proj.friendlyName ?? ""}`.toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });

  if (tokens.length === 0) {
    return [...filtered].sort((a, b) =>
      a.projectId.localeCompare(b.projectId)
    );
  }

  const firstToken = tokens[0];
  return [...filtered].sort((a, b) => {
    const aStarts = a.projectId.toLowerCase().startsWith(firstToken) ? 0 : 1;
    const bStarts = b.projectId.toLowerCase().startsWith(firstToken) ? 0 : 1;
    if (aStarts !== bStarts) return aStarts - bStarts;
    return a.projectId.localeCompare(b.projectId);
  });
}
