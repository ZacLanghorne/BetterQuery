import { describe, expect, it } from "vitest";
import {
  fileBasename,
  isPathInsideDir,
  languageIdForFilename,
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

  it("maps file extensions to Monaco language IDs", () => {
    expect(languageIdForFilename("revenue.sql")).toBe("bigquery-sql");
    expect(languageIdForFilename("script.bqsql")).toBe("bigquery-sql");
    expect(languageIdForFilename("schema.json")).toBe("json");
    expect(languageIdForFilename("README.md")).toBe("markdown");
    expect(languageIdForFilename(null)).toBe("bigquery-sql");
  });
});
