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

  it("treats explanatory SQL blocks without -- betterquery-edit as snippets rather than diff proposals", () => {
    const reply = [
      "Here is how `QUALIFY` works in BigQuery:",
      "",
      "```sql",
      "SELECT user_id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY ts DESC) AS rn",
      "FROM `proj.ds.events`",
      "QUALIFY rn = 1;",
      "```",
    ].join("\n");

    const proposals = extractSqlProposals(
      reply,
      "SELECT * FROM `proj.ds.other`;",
      null,
      "msg-explain"
    );
    expect(proposals).toHaveLength(0);
  });

  it("matches proposals by exact segmentIndex when explanatory SQL precedes an edit proposal", () => {
    const reply = [
      "First, this shows the pattern:",
      "",
      "```sql",
      "SELECT 1 AS example;",
      "```",
      "",
      "Here is the fix for your query:",
      "",
      "```sql",
      "-- betterquery-edit: full",
      "SELECT id FROM `proj.ds.events`;",
      "```",
    ].join("\n");

    const proposals = extractSqlProposals(
      reply,
      "SELECT * FROM `proj.ds.events`;",
      null,
      "msg-mixed"
    );
    expect(proposals).toHaveLength(1);
    expect(proposals[0].segmentIndex).toBe(3);
    expect(proposals[0].target).toBe("full");
  });

  it("ignores SQL blocks identical to the baseline", () => {
    const proposals = extractSqlProposals(
      "```sql\n-- betterquery-edit: full\nSELECT 1\n```",
      "SELECT 1",
      null,
      "msg-2"
    );
    expect(proposals).toHaveLength(0);
  });

  it("splices a single-statement reply into the matching query of a multi-statement script", () => {
    const fullScript = [
      "-- Query 1: daily revenue",
      "SELECT order_date, SUM(amount) AS rev",
      "FROM `proj.core.orders`",
      "GROUP BY 1;",
      "",
      "-- Query 2: active customers",
      "SELECT *",
      "FROM `proj.core.customers`",
      "WHERE status = 'active';",
      "",
      "-- Query 3: cleanup",
      "SELECT COUNT(*) FROM `proj.core.sessions`;",
    ].join("\n");

    const reply = [
      "Optimized Query 2 to prune columns:",
      "",
      "```sql",
      "-- betterquery-edit: statement",
      "SELECT customer_id, email",
      "FROM `proj.core.customers`",
      "WHERE status = 'active'",
      "  AND updated_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 30 DAY)",
      "```",
    ].join("\n");

    const proposals = extractSqlProposals(reply, fullScript, null, "msg-3");
    expect(proposals).toHaveLength(1);
    const prop = proposals[0];
    expect(prop.target).toBe("statement");
    expect(prop.targetLineRange).toEqual([6, 9]);
    expect(prop.applySql).toContain("-- Query 1: daily revenue");
    expect(prop.applySql).toContain("FROM `proj.core.orders`");
    expect(prop.applySql).toContain("-- Query 3: cleanup");
    expect(prop.applySql).toContain("SELECT customer_id, email");
    expect(prop.applySql).toContain("INTERVAL 30 DAY);");
    expect(prop.destructiveWarning).toBeNull();
  });

  it("supports explicit -- betterquery-edit: statement and -- betterquery-edit: lines directives", () => {
    const fullScript = [
      "SELECT 1 AS first_query;",
      "",
      "SELECT 2 AS second_query;",
      "",
      "SELECT 3 AS third_query;",
    ].join("\n");

    const stmtReply = [
      "```sql",
      "-- betterquery-edit: statement",
      "SELECT 20 AS second_query",
      "```",
    ].join("\n");

    const activeStmt = {
      sql: "SELECT 2 AS second_query;",
      startOffset: fullScript.indexOf("SELECT 2"),
      endOffset: fullScript.indexOf("SELECT 2") + "SELECT 2 AS second_query;".length,
      startLine: 3,
      endLine: 3,
    };

    const stmtProps = extractSqlProposals(
      stmtReply,
      fullScript,
      null,
      "msg-4",
      activeStmt
    );
    expect(stmtProps).toHaveLength(1);
    expect(stmtProps[0].target).toBe("statement");
    expect(stmtProps[0].applySql).toBe(
      [
        "SELECT 1 AS first_query;",
        "",
        "SELECT 20 AS second_query;",
        "",
        "SELECT 3 AS third_query;",
      ].join("\n")
    );

    const linesReply = [
      "```sql",
      "-- betterquery-edit: lines 3-3",
      "SELECT 200 AS second_query;",
      "```",
    ].join("\n");
    const lineProps = extractSqlProposals(linesReply, fullScript, null, "msg-5");
    expect(lineProps).toHaveLength(1);
    expect(lineProps[0].target).toBe("statement");
    expect(lineProps[0].targetLineRange).toEqual([3, 3]);
    expect(lineProps[0].applySql).toContain("SELECT 200 AS second_query;");
    expect(lineProps[0].applySql).toContain("SELECT 1 AS first_query;");
    expect(lineProps[0].applySql).toContain("SELECT 3 AS third_query;");
  });

  it("flags destructiveWarning when a full-script replacement deletes over half of a long script", () => {
    const longScript = Array.from({ length: 30 }, (_, i) => `SELECT ${i + 1} AS c_${i};`).join("\n");
    const reply = [
      "```sql",
      "-- betterquery-edit: full",
      "SELECT 999 AS replaced;",
      "```",
    ].join("\n");

    const proposals = extractSqlProposals(reply, longScript, null, "msg-6");
    expect(proposals).toHaveLength(1);
    expect(proposals[0].target).toBe("full");
    expect(proposals[0].destructiveWarning).toContain("Large deletion");
  });
});

describe("computeSimpleLineDiff", () => {
  it("tracks added and removed lines cleanly", () => {
    const diff = computeSimpleLineDiff("SELECT *\nFROM t", "SELECT id\nFROM t\nLIMIT 10");
    expect(diff.addedLines).toBe(2);
    expect(diff.removedLines).toBe(1);
  });

  it("computes exact small deltas on 300+ line scripts via prefix/suffix trimming", () => {
    const lines = Array.from({ length: 320 }, (_, i) => `SELECT ${i} AS col_${i};`);
    const orig = lines.join("\n");
    const modifiedLines = [...lines];
    modifiedLines[160] = "SELECT 160 AS updated_col;";
    const mod = modifiedLines.join("\n");

    const diff = computeSimpleLineDiff(orig, mod);
    expect(diff.addedLines).toBe(1);
    expect(diff.removedLines).toBe(1);
  });
});
