import type { FavouriteFolder, FavouriteItem } from "../types/ipc";

export interface FavouriteDisplayInfo {
  defaultName: string;
  primaryName: string;
  subtitle: string;
  hasCustomLabel: boolean;
  fqn: string;
  backtickedId: string;
  insertText: string;
  resolvedType: string;
}

export interface FavouriteFolderGroup {
  folder: FavouriteFolder;
  items: FavouriteItem[];
}

export interface FavouriteFolderNode {
  folder: FavouriteFolder;
  children: FavouriteFolderNode[];
  items: FavouriteItem[];
  totalItemCount: number;
}

export interface FlattenedFolderOption {
  folder: FavouriteFolder;
  depth: number;
  displayPath: string;
}

export function resolveFavouriteResourceType(fav: FavouriteItem): string {
  if (fav.kind === "query") {
    return "QUERY";
  }
  if (fav.resourceType && fav.resourceType.trim().length > 0) {
    return fav.resourceType.toUpperCase();
  }
  switch (fav.kind) {
    case "project":
      return "PROJECT";
    case "dataset":
      return "DATASET";
    case "view":
      return "VIEW";
    case "routine":
      return "ROUTINE";
    default:
      return "TABLE";
  }
}

function summarizeSqlPreview(sql: string | null | undefined): string {
  if (!sql) return "";
  const compact = sql.replace(/\s+/g, " ").trim();
  if (compact.length <= 72) return compact;
  return `${compact.slice(0, 69)}...`;
}

export function resolveFavouriteDisplay(
  fav: FavouriteItem
): FavouriteDisplayInfo {
  if (fav.kind === "query") {
    const defaultName = "Saved Query";
    const trimmedLabel = fav.label?.trim() ?? "";
    const hasCustomLabel = trimmedLabel.length > 0;
    const primaryName = hasCustomLabel ? trimmedLabel : defaultName;
    const sql = fav.sqlText ?? "";
    return {
      defaultName,
      primaryName,
      subtitle: summarizeSqlPreview(sql) || "SQL query",
      hasCustomLabel,
      fqn: primaryName,
      backtickedId: sql,
      insertText: sql,
      resolvedType: "QUERY",
    };
  }

  const defaultName = fav.resourceName ?? fav.datasetId ?? fav.projectId;
  const trimmedLabel = fav.label?.trim() ?? "";
  const hasCustomLabel = trimmedLabel.length > 0;
  const primaryName = hasCustomLabel ? trimmedLabel : defaultName;

  const fqn =
    fav.resourceName && fav.datasetId
      ? `${fav.projectId}.${fav.datasetId}.${fav.resourceName}`
      : fav.datasetId
        ? `${fav.projectId}.${fav.datasetId}`
        : fav.projectId;

  const subtitle = hasCustomLabel
    ? fqn
    : fav.resourceName && fav.datasetId
      ? `${fav.projectId}.${fav.datasetId}`
      : fav.datasetId
        ? fav.projectId
        : "project";

  const backtickedId = `\`${fqn}\``;
  return {
    defaultName,
    primaryName,
    subtitle,
    hasCustomLabel,
    fqn,
    backtickedId,
    insertText: backtickedId,
    resolvedType: resolveFavouriteResourceType(fav),
  };
}

export function groupFavouritesByFolder(
  folders: FavouriteFolder[],
  favourites: FavouriteItem[]
): {
  folderGroups: FavouriteFolderGroup[];
  unfiled: FavouriteItem[];
} {
  const byFolder = new Map<string, FavouriteItem[]>();
  for (const folder of folders) {
    byFolder.set(folder.id, []);
  }

  const unfiled: FavouriteItem[] = [];
  for (const fav of favourites) {
    if (fav.folderId && byFolder.has(fav.folderId)) {
      byFolder.get(fav.folderId)!.push(fav);
    } else {
      unfiled.push(fav);
    }
  }

  const folderGroups = folders.map((folder) => ({
    folder,
    items: byFolder.get(folder.id) ?? [],
  }));

  return { folderGroups, unfiled };
}

export function buildFavouriteFolderTree(
  folders: FavouriteFolder[],
  favourites: FavouriteItem[]
): {
  rootFolders: FavouriteFolderNode[];
  unfiled: FavouriteItem[];
} {
  const { folderGroups, unfiled } = groupFavouritesByFolder(folders, favourites);
  const nodeMap = new Map<string, FavouriteFolderNode>();
  for (const { folder, items } of folderGroups) {
    nodeMap.set(folder.id, {
      folder,
      children: [],
      items,
      totalItemCount: items.length,
    });
  }

  // Detect any parent cycle safely so corrupted rows fall back to root
  const createsCycle = (folderId: string, parentId: string): boolean => {
    let cur: string | null = parentId;
    const seen = new Set<string>([folderId]);
    while (cur) {
      if (seen.has(cur)) return true;
      seen.add(cur);
      cur = nodeMap.get(cur)?.folder.parentId ?? null;
    }
    return false;
  };

  const rootFolders: FavouriteFolderNode[] = [];
  for (const folder of folders) {
    const node = nodeMap.get(folder.id)!;
    const pid = folder.parentId;
    if (pid && nodeMap.has(pid) && !createsCycle(folder.id, pid)) {
      nodeMap.get(pid)!.children.push(node);
    } else {
      rootFolders.push(node);
    }
  }

  const computeTotals = (node: FavouriteFolderNode): number => {
    let total = node.items.length;
    for (const child of node.children) {
      total += computeTotals(child);
    }
    node.totalItemCount = total;
    return total;
  };
  for (const root of rootFolders) {
    computeTotals(root);
  }

  return { rootFolders, unfiled };
}

export function flattenFoldersWithDepth(
  rootFolders: FavouriteFolderNode[]
): FlattenedFolderOption[] {
  const out: FlattenedFolderOption[] = [];
  const visit = (
    nodes: FavouriteFolderNode[],
    depth: number,
    ancestors: string[]
  ) => {
    for (const node of nodes) {
      const pathParts = [...ancestors, node.folder.name];
      out.push({
        folder: node.folder,
        depth,
        displayPath: pathParts.join(" / "),
      });
      visit(node.children, depth + 1, pathParts);
    }
  };
  visit(rootFolders, 0, []);
  return out;
}

export function isDescendantFolder(
  folders: FavouriteFolder[],
  ancestorId: string,
  candidateId: string | null
): boolean {
  if (!candidateId) return false;
  if (ancestorId === candidateId) return true;
  const parentMap = new Map<string, string | null>();
  for (const f of folders) {
    parentMap.set(f.id, f.parentId);
  }
  let cur: string | null = candidateId;
  const visited = new Set<string>();
  while (cur) {
    if (cur === ancestorId) return true;
    if (visited.has(cur)) return false;
    visited.add(cur);
    cur = parentMap.get(cur) ?? null;
  }
  return false;
}
