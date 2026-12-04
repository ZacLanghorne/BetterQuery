import { describe, expect, it } from "vitest";
import {
  buildBigQueryChatPrompt,
  buildChatModelPickerState,
  computeSimpleLineDiff,
  extractSqlProposals,
  splitMarkdownSegments,
} from "./copilot-chat-parser";

describe("buildChatModelPickerState", () => {
  it("collapses free-tier Auto model without producing duplicate Auto (Auto)", () => {
    const state = buildChatModelPickerState([
      {
        id: "auto",
        name: "Auto",
        scopes: ["chat-panel"],
        preview: false,
        isChatDefault: true,
        isChatFallback: false,
      },
      {
        id: "gpt-41-copilot",
        name: "GPT-4.1 Copilot",
        scopes: ["completion"],
        preview: false,
      },
    ]);

    expect(state.autoLabel).toBe("Auto");
    expect(state.defaultModelId).toBe("auto");
    expect(state.explicitModels).toEqual([]);
  });

  it("excludes Auto from explicitModels and labels non-auto default cleanly", () => {
    const state = buildChatModelPickerState([
      {
        id: "auto",
        name: "Auto",
        scopes: ["chat-panel"],
        preview: false,
      },
      {
        id: "gpt-4.1",
        name: "GPT-4.1",
        scopes: ["chat-panel"],
        preview: false,
        isChatDefault: true,
      },
      {
        id: "claude-sonnet-4",
        name: "Claude Sonnet 4",
        scopes: ["chat-panel"],
        preview: true,
      },
    ]);

    expect(state.autoLabel).toBe("Auto (GPT-4.1)");
    expect(state.defaultModelId).toBe("gpt-4.1");
    expect(state.explicitModels.map((m) => m.id)).toEqual([
      "gpt-4.1",
      "claude-sonnet-4",
    ]);
  });
});

describe("buildBigQueryChatPrompt", () => {
  it("assembles metadata-only schema context, script, selection, and error", () => {
    const prompt = buildBigQueryChatPrompt({
      userPrompt: "Exclude restricted columns and filter partition date.",
      tabTitle: "Query 1",
      sql: "SELECT * FROM ds.customers",
      includeScript: true,
      selection: "SELECT *",
      selectionLines: [1, 1],
      activeError: 'Access Denied: policy tag "Finance : pii" on column ds.customers.ssn.',
      includeError: true,
      schemaContextDdl: "CREATE TABLE `ds.customers` (`id` STRING, `ssn` STRING);",
    });

    expect(prompt).toContain("never table row data");
    expect(prompt).toContain("CREATE TABLE `ds.customers`");
    expect(prompt).toContain("Highlighted Selection (lines 1-1):");
    expect(prompt).toContain("Current BigQuery Error:");
    expect(prompt).toContain("Exclude restricted columns");
  });
});

describe("splitMarkdownSegments & extractSqlProposals", () => {
  it("parses prose, edit marker, and computes line diff", () => {
    const reply = [
      "Here is a lower-cost version filtering on `_PARTITIONDATE`:",
      "",
      "```sql",
      "-- betterquery-edit: full",
      "SELECT id, created_at",
      "FROM ds.events",
      "WHERE DATE(created_at) >= CURRENT_DATE() - 7;",
      "```",
    ].join("\n");

    const segments = splitMarkdownSegments(reply);
    expect(segments).toHaveLength(2);
    expect(segments[0].kind).toBe("prose");
    expect(segments[1]).toMatchObject({
      kind: "code",
      language: "sql",
      editTarget: "full",
    });

    const proposals = extractSqlProposals(
      reply,
      "SELECT *\nFROM ds.events;",
      null,
      "msg-1"
    );
    expect(proposals).toHaveLength(1);
    expect(proposals[0].target).toBe("full");
    expect(proposals[0].diff.addedLines).toBeGreaterThan(0);
    expect(proposals[0].diff.removedLines).toBeGreaterThan(0);
  });

  it("ignores SQL blocks identical to the baseline", () => {
    const proposals = extractSqlProposals(
      "```sql\nSELECT 1\n```",
      "SELECT 1",
      null,
      "msg-2"
    );
    expect(proposals).toHaveLength(0);
  });
});

describe("computeSimpleLineDiff", () => {
  it("tracks added and removed lines cleanly", () => {
    const diff = computeSimpleLineDiff("SELECT *\nFROM t", "SELECT id\nFROM t\nLIMIT 10");
    expect(diff.addedLines).toBe(2);
    expect(diff.removedLines).toBe(1);
  });
});
