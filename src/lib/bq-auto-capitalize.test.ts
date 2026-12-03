import { describe, expect, it } from "vitest";
import { findAutoCapitalizeEdit } from "./bq-auto-capitalize";

describe("findAutoCapitalizeEdit", () => {
  it("returns uppercase edits for lowercase and mixed-case SQL keywords", () => {
    expect(findAutoCapitalizeEdit("select")).toEqual({
      startOffset: 0,
      endOffset: 6,
      replacement: "SELECT",
    });
    expect(findAutoCapitalizeEdit("SELECT * FroM")).toEqual({
      startOffset: 9,
      endOffset: 13,
      replacement: "FROM",
    });
    expect(findAutoCapitalizeEdit("SELECT 1\nwhere")).toEqual({
      startOffset: 9,
      endOffset: 14,
      replacement: "WHERE",
    });
  });

  it("ignores already uppercase keywords, non-keywords, and dotted identifiers", () => {
    expect(findAutoCapitalizeEdit("SELECT")).toBeNull();
    expect(findAutoCapitalizeEdit("SELECT users")).toBeNull();
    expect(findAutoCapitalizeEdit("SELECT t.select")).toBeNull();
  });

  it("ignores keywords inside strings, backticks, line comments, and block comments", () => {
    expect(findAutoCapitalizeEdit("SELECT 'from")).toBeNull();
    expect(findAutoCapitalizeEdit('SELECT "select')).toBeNull();
    expect(findAutoCapitalizeEdit("SELECT '''where")).toBeNull();
    expect(findAutoCapitalizeEdit("SELECT * FROM `select")).toBeNull();
    expect(findAutoCapitalizeEdit("-- select")).toBeNull();
    expect(findAutoCapitalizeEdit("# where")).toBeNull();
    expect(findAutoCapitalizeEdit("/* order")).toBeNull();

    // Resumes after closing string, backtick, comment, or newline
    expect(findAutoCapitalizeEdit("SELECT 'ok' from")).toEqual({
      startOffset: 12,
      endOffset: 16,
      replacement: "FROM",
    });
    expect(findAutoCapitalizeEdit("/* comment */ select")).toEqual({
      startOffset: 14,
      endOffset: 20,
      replacement: "SELECT",
    });
    expect(findAutoCapitalizeEdit("-- comment\nselect")).toEqual({
      startOffset: 11,
      endOffset: 17,
      replacement: "SELECT",
    });
  });
});
