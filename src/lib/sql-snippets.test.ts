import { describe, expect, it } from "vitest";
import type { FavouriteFolder, FavouriteItem } from "../types/ipc";
import {
  prepareSnippetForInsertion,
  rankFavouriteSnippets,
  validateSnippetTrigger,
} from "./sql-snippets";

function makeQueryFav(overrides: Partial<FavouriteItem> = {}): FavouriteItem {
  return {
    id: "q-1",
    kind: "query",
    projectId: "",
    datasetId: null,
    resourceName: null,
    label: "Create Table",
    folderId: null,
    resourceType: null,
    sqlText: "CREATE OR REPLACE TABLE `${1:p.d.tbl}` AS\nSELECT *\nFROM `${2:p.d.src}`\n${cursor}",
    trigger: "ct",
    createdAt: 100,
    ...overrides,
  };
}

describe("sql-snippets", () => {
  it("validates optional snippet triggers cleanly", () => {
    expect(validateSnippetTrigger("   ")).toEqual({
      valid: true,
      normalized: null,
    });
    expect(validateSnippetTrigger("  ct  ")).toEqual({
      valid: true,
      normalized: "ct",
    });
    expect(validateSnippetTrigger("ct table").valid).toBe(false);
    expect(validateSnippetTrigger("a".repeat(41)).valid).toBe(false);
  });

  it("prepares plain SQL verbatim and converts tabstop/${cursor} snippets safely", () => {
    const plainRegexSql = "SELECT * FROM `p.d.users` WHERE REGEXP_CONTAINS(email, r'^[a-z]+$');";
    expect(prepareSnippetForInsertion(plainRegexSql)).toEqual({
      text: plainRegexSql,
      isSnippet: false,
    });

    const snippetSql =
      "CREATE TABLE `${1:proj.ds.tbl}` AS\nSELECT '${2:ok}', r'^a$'\n${cursor}";
    expect(prepareSnippetForInsertion(snippetSql)).toEqual({
      text: "CREATE TABLE `${1:proj.ds.tbl}` AS\nSELECT '${2:ok}', r'^a\\$'\n$0",
      isSnippet: true,
    });
  });

  it("ranks query favourites prioritizing exact and prefix trigger matches", () => {
    const folders: FavouriteFolder[] = [
      { id: "f1", name: "DDL", parentId: null, sortOrder: 0, createdAt: 1 },
    ];
    const tableFav = makeQueryFav({
      id: "t-1",
      kind: "table",
      label: "ct_table",
      projectId: "p",
      datasetId: "d",
      resourceName: "ct_table",
      sqlText: null,
      trigger: null,
    });
    const qExact = makeQueryFav({
      id: "q-exact",
      label: "Create Table",
      trigger: "ct",
      folderId: "f1",
    });
    const qPrefix = makeQueryFav({
      id: "q-prefix",
      label: "Create Temp Table",
      trigger: "ctemp",
    });
    const qNameOnly = makeQueryFav({
      id: "q-name",
      label: "CTE Template",
      trigger: null,
      sqlText: "WITH base AS (SELECT 1) SELECT * FROM base",
    });

    // Empty query puts triggered items first alphabetically, excludes non-query favs
    const all = rankFavouriteSnippets(
      [tableFav, qNameOnly, qPrefix, qExact],
      folders,
      ""
    );
    expect(all.map((x) => x.fav.id)).toEqual(["q-exact", "q-prefix", "q-name"]);
    expect(all[0].folderPath).toBe("DDL");

    // Search "ct" puts exact trigger "ct" first, then prefix "ctemp", then name "CTE Template"
    const matches = rankFavouriteSnippets(
      [tableFav, qNameOnly, qPrefix, qExact],
      folders,
      "ct"
    );
    expect(matches.map((x) => x.fav.id)).toEqual(["q-exact", "q-prefix", "q-name"]);
  });
});
