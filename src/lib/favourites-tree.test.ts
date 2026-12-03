import { describe, expect, it } from "vitest";
import type { FavouriteFolder, FavouriteItem } from "../types/ipc";
import {
  buildFavouriteFolderTree,
  flattenFoldersWithDepth,
  groupFavouritesByFolder,
  isDescendantFolder,
  resolveFavouriteDisplay,
  resolveFavouriteResourceType,
} from "./favourites-tree";

function makeFav(overrides: Partial<FavouriteItem> = {}): FavouriteItem {
  return {
    id: "fav-1",
    kind: "table",
    projectId: "analytics-prod",
    datasetId: "core",
    resourceName: "orders",
    label: null,
    folderId: null,
    resourceType: null,
    sqlText: null,
    createdAt: 100,
    ...overrides,
  };
}

describe("favourites-tree", () => {
  it("resolves exact BigQuery object types preferring cached resourceType", () => {
    expect(
      resolveFavouriteResourceType(makeFav({ kind: "project", datasetId: null, resourceName: null }))
    ).toBe("PROJECT");
    expect(
      resolveFavouriteResourceType(makeFav({ kind: "dataset", resourceName: null }))
    ).toBe("DATASET");
    expect(resolveFavouriteResourceType(makeFav({ kind: "view" }))).toBe("VIEW");
    expect(resolveFavouriteResourceType(makeFav({ kind: "routine" }))).toBe(
      "ROUTINE"
    );
    expect(
      resolveFavouriteResourceType(
        makeFav({ kind: "view", resourceType: "MATERIALIZED_VIEW" })
      )
    ).toBe("MATERIALIZED_VIEW");
    expect(
      resolveFavouriteResourceType(
        makeFav({ kind: "table", resourceType: "EXTERNAL" })
      )
    ).toBe("EXTERNAL");
  });

  it("formats custom labels and underlying target paths cleanly", () => {
    const plain = resolveFavouriteDisplay(makeFav());
    expect(plain.hasCustomLabel).toBe(false);
    expect(plain.primaryName).toBe("orders");
    expect(plain.subtitle).toBe("analytics-prod.core");
    expect(plain.backtickedId).toBe("`analytics-prod.core.orders`");

    const custom = resolveFavouriteDisplay(
      makeFav({ label: "  Daily Orders Table  " })
    );
    expect(custom.hasCustomLabel).toBe(true);
    expect(custom.primaryName).toBe("Daily Orders Table");
    expect(custom.defaultName).toBe("orders");
    expect(custom.subtitle).toBe("analytics-prod.core.orders");
    expect(custom.insertText).toBe("`analytics-prod.core.orders`");

    const queryFav = resolveFavouriteDisplay(
      makeFav({
        kind: "query",
        projectId: "",
        datasetId: null,
        resourceName: null,
        label: "DAU Metric",
        sqlText: "SELECT\n  COUNT(DISTINCT user_id)\nFROM `p.d.events`;",
      })
    );
    expect(queryFav.resolvedType).toBe("QUERY");
    expect(queryFav.primaryName).toBe("DAU Metric");
    expect(queryFav.subtitle).toBe(
      "SELECT COUNT(DISTINCT user_id) FROM `p.d.events`;"
    );
    expect(queryFav.insertText).toBe(
      "SELECT\n  COUNT(DISTINCT user_id)\nFROM `p.d.events`;"
    );
  });

  it("groups favourites by folder and puts orphaned items in unfiled", () => {
    const folders: FavouriteFolder[] = [
      { id: "f1", name: "Finance", parentId: null, sortOrder: 0, createdAt: 1 },
      { id: "f2", name: "Marketing", parentId: null, sortOrder: 1, createdAt: 2 },
    ];
    const items: FavouriteItem[] = [
      makeFav({ id: "a", folderId: "f1" }),
      makeFav({ id: "b", folderId: null }),
      makeFav({ id: "c", folderId: "missing-folder" }),
      makeFav({ id: "d", folderId: "f1" }),
    ];

    const grouped = groupFavouritesByFolder(folders, items);
    expect(grouped.folderGroups[0].items.map((x) => x.id)).toEqual(["a", "d"]);
    expect(grouped.folderGroups[1].items).toEqual([]);
    expect(grouped.unfiled.map((x) => x.id)).toEqual(["b", "c"]);
  });

  it("builds nested folder trees, computes recursive counts, flattens paths, and detects descendants", () => {
    const folders: FavouriteFolder[] = [
      { id: "f1", name: "Analytics", parentId: null, sortOrder: 0, createdAt: 1 },
      { id: "f2", name: "Finance", parentId: "f1", sortOrder: 1, createdAt: 2 },
      { id: "f3", name: "Daily", parentId: "f2", sortOrder: 2, createdAt: 3 },
      { id: "f4", name: "Adhoc", parentId: null, sortOrder: 3, createdAt: 4 },
    ];
    const items: FavouriteItem[] = [
      makeFav({ id: "i1", folderId: "f1" }),
      makeFav({ id: "i2", folderId: "f3" }),
      makeFav({ id: "i3", folderId: "f3" }),
      makeFav({ id: "i4", folderId: null }),
    ];

    const tree = buildFavouriteFolderTree(folders, items);
    expect(tree.unfiled.map((i) => i.id)).toEqual(["i4"]);
    expect(tree.rootFolders).toHaveLength(2);
    expect(tree.rootFolders[0].totalItemCount).toBe(3);
    expect(tree.rootFolders[0].children[0].folder.id).toBe("f2");
    expect(tree.rootFolders[0].children[0].totalItemCount).toBe(2);
    expect(tree.rootFolders[0].children[0].children[0].folder.id).toBe("f3");

    const flat = flattenFoldersWithDepth(tree.rootFolders);
    expect(flat.map((o) => `${o.depth}:${o.displayPath}`)).toEqual([
      "0:Analytics",
      "1:Analytics / Finance",
      "2:Analytics / Finance / Daily",
      "0:Adhoc",
    ]);

    expect(isDescendantFolder(folders, "f1", "f1")).toBe(true);
    expect(isDescendantFolder(folders, "f1", "f3")).toBe(true);
    expect(isDescendantFolder(folders, "f2", "f1")).toBe(false);
    expect(isDescendantFolder(folders, "f1", "f4")).toBe(false);
  });
});
