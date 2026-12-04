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

export function matchesFavouriteSearch(
  fav: FavouriteItem,
  queryTokens: string[],
  folderPathText = ""
): boolean {
  if (queryTokens.length === 0) return true;
  const display = resolveFavouriteDisplay(fav);
  const haystack = [
    display.primaryName,
    display.defaultName,
    display.fqn,
    display.resolvedType,
    fav.kind,
    fav.trigger ?? "",
    fav.projectId,
    fav.datasetId ?? "",
    fav.resourceName ?? "",
    fav.sqlText ?? "",
    folderPathText,
  ]
    .join("\n")
    .toLowerCase();

  return queryTokens.every((tok) => haystack.includes(tok));
}

export function filterFavouriteFolderTree(
  rootFolders: FavouriteFolderNode[],
  unfiled: FavouriteItem[],
  query: string
): {
  rootFolders: FavouriteFolderNode[];
  unfiled: FavouriteItem[];
  matchCount: number;
  isFiltered: boolean;
} {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) {
    const matchCount =
      rootFolders.reduce((sum, n) => sum + n.totalItemCount, 0) + unfiled.length;
    return {
      rootFolders,
      unfiled,
      matchCount,
      isFiltered: false,
    };
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean);

  const filterNode = (
    node: FavouriteFolderNode,
    ancestors: string[]
  ): FavouriteFolderNode | null => {
    const pathParts = [...ancestors, node.folder.name];
    const folderPathText = pathParts.join(" / ");
    const folderPathLower = folderPathText.toLowerCase();

    if (tokens.every((tok) => folderPathLower.includes(tok))) {
      return node;
    }

    const filteredChildren: FavouriteFolderNode[] = [];
    for (const child of node.children) {
      const filteredChild = filterNode(child, pathParts);
      if (filteredChild) {
        filteredChildren.push(filteredChild);
      }
    }

    const filteredItems = node.items.filter((item) =>
      matchesFavouriteSearch(item, tokens, folderPathText)
    );

    if (filteredChildren.length === 0 && filteredItems.length === 0) {
      return null;
    }

    const totalItemCount =
      filteredItems.length +
      filteredChildren.reduce((sum, c) => sum + c.totalItemCount, 0);

    return {
      folder: node.folder,
      children: filteredChildren,
      items: filteredItems,
      totalItemCount,
    };
  };

  const filteredRoots: FavouriteFolderNode[] = [];
  for (const root of rootFolders) {
    const filtered = filterNode(root, []);
    if (filtered) {
      filteredRoots.push(filtered);
    }
  }

  const filteredUnfiled = unfiled.filter((item) =>
    matchesFavouriteSearch(item, tokens, "")
  );

  const matchCount =
    filteredRoots.reduce((sum, n) => sum + n.totalItemCount, 0) +
    filteredUnfiled.length;

  return {
    rootFolders: filteredRoots,
    unfiled: filteredUnfiled,
    matchCount,
    isFiltered: true,
  };
}

export function searchFavouritesFlat(
  folders: FavouriteFolder[],
  favourites: FavouriteItem[],
  query: string,
  limit = 8
): Array<{ fav: FavouriteItem; folderPath: string }> {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return [];

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];

  const { rootFolders } = buildFavouriteFolderTree(folders, favourites);
  const pathByFolderId = new Map<string, string>();
  for (const opt of flattenFoldersWithDepth(rootFolders)) {
    pathByFolderId.set(opt.folder.id, opt.displayPath);
  }

  const scored: Array<{
    fav: FavouriteItem;
    folderPath: string;
    rank: number;
    primaryLower: string;
  }> = [];

  for (const fav of favourites) {
    const folderPath = fav.folderId
      ? (pathByFolderId.get(fav.folderId) ?? "")
      : "";
    if (!matchesFavouriteSearch(fav, tokens, folderPath)) continue;
    const display = resolveFavouriteDisplay(fav);
    const primaryLower = display.primaryName.toLowerCase();
    const rank = primaryLower.startsWith(trimmed)
      ? 0
      : primaryLower.includes(trimmed)
        ? 1
        : 2;
    scored.push({ fav, folderPath, rank, primaryLower });
  }

  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.primaryLower.localeCompare(b.primaryLower);
  });

  return scored.slice(0, limit).map(({ fav, folderPath }) => ({
    fav,
    folderPath,
  }));
}
