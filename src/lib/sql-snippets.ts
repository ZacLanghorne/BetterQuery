import type { FavouriteFolder, FavouriteItem } from "../types/ipc";
import {
  buildFavouriteFolderTree,
  flattenFoldersWithDepth,
  matchesFavouriteSearch,
  resolveFavouriteDisplay,
} from "./favourites-tree";

const PLACEHOLDER_RE = /\$\{cursor\}|\$\{\d+(?:[:/|][^}]*)?\}|\$\d+\b/i;
const SNIPPET_TOKEN_RE = /(\\\$)|(\$\{\d+(?:[:/|][^}]*)?\})|(\$\d+\b)|(\$)/g;

export interface TriggerValidationResult {
  valid: boolean;
  normalized: string | null;
  error?: string;
}

export function validateSnippetTrigger(raw: string): TriggerValidationResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: true, normalized: null };
  }
  if (/\s/.test(trimmed)) {
    return {
      valid: false,
      normalized: null,
      error: "Trigger cannot contain spaces.",
    };
  }
  if (trimmed.length > 40) {
    return {
      valid: false,
      normalized: null,
      error: "Trigger must be 40 characters or fewer.",
    };
  }
  return { valid: true, normalized: trimmed };
}

export function prepareSnippetForInsertion(sql: string): {
  text: string;
  isSnippet: boolean;
} {
  if (!PLACEHOLDER_RE.test(sql)) {
    return { text: sql, isSnippet: false };
  }

  const withCursorConverted = sql.replace(/\$\{cursor\}/gi, "$0");
  const text = withCursorConverted.replace(
    SNIPPET_TOKEN_RE,
    (
      _full,
      escapedDollar: string | undefined,
      bracedTabstop: string | undefined,
      numericTabstop: string | undefined,
      strayDollar: string | undefined
    ) => {
      if (escapedDollar) return "\\$";
      if (bracedTabstop) return bracedTabstop;
      if (numericTabstop) return numericTabstop;
      if (strayDollar) return "\\$";
      return _full;
    }
  );
  return { text, isSnippet: true };
}

export function rankFavouriteSnippets(
  favourites: FavouriteItem[],
  folders: FavouriteFolder[],
  query: string
): Array<{ fav: FavouriteItem; folderPath: string }> {
  const queryFavs = favourites.filter(
    (f) => f.kind === "query" && Boolean(f.sqlText?.trim())
  );
  if (queryFavs.length === 0) return [];

  const { rootFolders } = buildFavouriteFolderTree(folders, favourites);
  const pathByFolderId = new Map<string, string>();
  for (const opt of flattenFoldersWithDepth(rootFolders)) {
    pathByFolderId.set(opt.folder.id, opt.displayPath);
  }

  const trimmed = query.trim().toLowerCase();
  if (!trimmed) {
    return [...queryFavs]
      .sort((a, b) => {
        const at = a.trigger?.trim() ?? "";
        const bt = b.trigger?.trim() ?? "";
        if (at && !bt) return -1;
        if (!at && bt) return 1;
        if (at && bt) return at.toLowerCase().localeCompare(bt.toLowerCase());
        return 0;
      })
      .map((fav) => ({
        fav,
        folderPath: fav.folderId ? (pathByFolderId.get(fav.folderId) ?? "") : "",
      }));
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const scored: Array<{
    fav: FavouriteItem;
    folderPath: string;
    rank: number;
    sortKey: string;
  }> = [];

  for (const fav of queryFavs) {
    const folderPath = fav.folderId
      ? (pathByFolderId.get(fav.folderId) ?? "")
      : "";
    if (!matchesFavouriteSearch(fav, tokens, folderPath)) continue;

    const triggerLower = fav.trigger?.trim().toLowerCase() ?? "";
    const display = resolveFavouriteDisplay(fav);
    const primaryLower = display.primaryName.toLowerCase();

    let rank = 4;
    if (triggerLower && triggerLower === trimmed) {
      rank = 0;
    } else if (triggerLower && triggerLower.startsWith(trimmed)) {
      rank = 1;
    } else if (primaryLower.startsWith(trimmed)) {
      rank = 2;
    } else if (primaryLower.includes(trimmed)) {
      rank = 3;
    }

    scored.push({
      fav,
      folderPath,
      rank,
      sortKey: `${triggerLower}\0${primaryLower}`,
    });
  }

  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.sortKey.localeCompare(b.sortKey);
  });

  return scored.map(({ fav, folderPath }) => ({ fav, folderPath }));
}
