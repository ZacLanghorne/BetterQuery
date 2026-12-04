import { describe, expect, it } from "vitest";
import {
  fileBasename,
  isPathInsideDir,
  isWindowsRootPath,
  joinWindowsPath,
  languageIdForFilename,
  normalizeWindowsPath,
  parentDirPath,
  pathsEqual,
  relativePathFrom,
} from "./path-utils";

describe("path-utils", () => {
  it("compares Windows paths case-insensitively and across slashes", () => {
    expect(pathsEqual("C:/SQL/Models/daily.sql", "c:\\sql\\models\\daily.sql")).toBe(
      true
    );
    expect(isPathInsideDir("C:\\SQL\\Models\\daily.sql", "c:/sql/models")).toBe(
      true
    );
    expect(isPathInsideDir("C:\\SQL2\\daily.sql", "C:\\SQL")).toBe(false);
    expect(relativePathFrom("C:\\SQL\\models\\daily.sql", "C:\\SQL")).toBe(
      "models\\daily.sql"
    );
    expect(fileBasename("C:\\SQL\\models\\daily.sql")).toBe("daily.sql");
    expect(parentDirPath("C:\\SQL\\models\\daily.sql")).toBe("C:\\SQL\\models");
  });

  it("handles drive roots, UNC shares, verbatim prefixes, and quotes safely", () => {
    expect(normalizeWindowsPath(' "Z:/" ')).toBe("Z:\\");
    expect(normalizeWindowsPath("Z:")).toBe("Z:\\");
    expect(normalizeWindowsPath("\\\\?\\UNC\\fileserver\\team_sql\\")).toBe(
      "\\\\fileserver\\team_sql"
    );
    expect(normalizeWindowsPath("\\\\?\\C:\\work\\sql")).toBe("C:\\work\\sql");

    expect(isWindowsRootPath("Z:\\")).toBe(true);
    expect(isWindowsRootPath("\\\\fileserver\\team_sql\\")).toBe(true);
    expect(isWindowsRootPath("Z:\\models")).toBe(false);

    expect(fileBasename("Z:\\")).toBe("Z:\\");
    expect(fileBasename("\\\\fileserver\\team_sql\\")).toBe("\\\\fileserver\\team_sql");
    expect(parentDirPath("Z:\\query.sql")).toBe("Z:\\");
    expect(parentDirPath("\\\\fileserver\\team_sql")).toBe("\\\\fileserver\\team_sql");
    expect(joinWindowsPath("Z:\\", "query.sql")).toBe("Z:\\query.sql");
    expect(isPathInsideDir("Z:\\models\\q.sql", "Z:\\")).toBe(true);
    expect(relativePathFrom("Z:\\models\\q.sql", "Z:\\")).toBe("models\\q.sql");
  });

  it("maps file extensions to Monaco language IDs", () => {
    expect(languageIdForFilename("revenue.sql")).toBe("bigquery-sql");
    expect(languageIdForFilename("script.bqsql")).toBe("bigquery-sql");
    expect(languageIdForFilename("schema.json")).toBe("json");
    expect(languageIdForFilename("README.md")).toBe("markdown");
    expect(languageIdForFilename(null)).toBe("bigquery-sql");
  });
});
