import { describe, expect, it } from "vitest";
import {
  buildInlineDocumentUri,
  isBenignInlineError,
  localPathToFileUri,
  normalizeInlineSuggestionText,
  resolveInlineDebounceMs,
  shouldRequestInlineCompletion,
} from "./copilot-inline";

describe("copilot-inline helpers", () => {
  it("builds safe document URIs from saved file paths or in-memory fallbacks", () => {
    expect(buildInlineDocumentUri("tab-123")).toBe(
      "inmemory://betterquery/tab-tab-123.sql"
    );
    expect(
      buildInlineDocumentUri("tab-123", "C:\\work\\my queries\\test#1.sql")
    ).toBe("file:///C:/work/my%20queries/test%231.sql");
    expect(localPathToFileUri("/home/user/queries/test.sql")).toBe(
      "file:///home/user/queries/test.sql"
    );
  });

  it("distinguishes benign cancellation/version errors from actionable errors", () => {
    expect(isBenignInlineError("Request was superseded (-32801)")).toBe(true);
    expect(isBenignInlineError("Document Version Mismatch")).toBe(true);
    expect(
      isBenignInlineError(
        "Copilot completion failed: Document is blocked by repository policy"
      )
    ).toBe(false);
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

  it("clamps inline debounce to 0..2000 ms with 0ms default", () => {
    expect(resolveInlineDebounceMs(undefined)).toBe(0);
    expect(resolveInlineDebounceMs(null)).toBe(0);
    expect(resolveInlineDebounceMs(Number.NaN)).toBe(0);
    expect(resolveInlineDebounceMs(0)).toBe(0);
    expect(resolveInlineDebounceMs(-50)).toBe(0);
    expect(resolveInlineDebounceMs(120)).toBe(120);
    expect(resolveInlineDebounceMs(5000)).toBe(2000);
  });
});
