import { describe, expect, it } from "vitest";
import {
  buildInlineDocumentUri,
  normalizeInlineSuggestionText,
  shouldRequestInlineCompletion,
} from "./copilot-inline";

describe("copilot-inline helpers", () => {
  it("builds safe in-memory document URIs", () => {
    expect(buildInlineDocumentUri("tab-123")).toBe(
      "inmemory://betterquery/tab-tab-123.sql"
    );
  });

  it("gates auto vs manual completions and empty scripts", () => {
    const base = {
      enabled: true,
      inlineEnabled: true,
      paused: false,
      authenticated: true,
      triggerMode: "auto" as const,
      explicit: false,
      linePrefix: "SELECT ",
      lineSuffix: "",
      fullSql: "SELECT ",
    };

    expect(shouldRequestInlineCompletion(base)).toBe(true);
    expect(
      shouldRequestInlineCompletion({ ...base, paused: true })
    ).toBe(false);
    expect(
      shouldRequestInlineCompletion({ ...base, authenticated: false })
    ).toBe(false);
    expect(
      shouldRequestInlineCompletion({
        ...base,
        triggerMode: "manual",
        explicit: false,
      })
    ).toBe(false);
    expect(
      shouldRequestInlineCompletion({
        ...base,
        triggerMode: "manual",
        explicit: true,
      })
    ).toBe(true);
    expect(
      shouldRequestInlineCompletion({
        ...base,
        lineSuffix: "FROM users",
      })
    ).toBe(false);
    expect(
      shouldRequestInlineCompletion({
        ...base,
        linePrefix: "   ",
        fullSql: "   \n  ",
      })
    ).toBe(false);
  });

  it("trims overlapping suffix when completion duplicates line tail", () => {
    expect(normalizeInlineSuggestionText("SELECT id, name;", ";")).toBe(
      "SELECT id, name"
    );
    expect(normalizeInlineSuggestionText("SELECT *\nFROM t", ";")).toBe(
      "SELECT *\nFROM t"
    );
  });
});
