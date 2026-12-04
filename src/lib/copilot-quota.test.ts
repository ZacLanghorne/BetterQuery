import { describe, expect, it } from "vitest";
import { formatMessageCredits, summarizeCopilotQuota } from "./copilot-quota";

describe("summarizeCopilotQuota", () => {
  it("returns null when quota is unavailable", () => {
    expect(summarizeCopilotQuota(null)).toBeNull();
  });

  it("prioritizes metered premium credits on paid/Enterprise plans", () => {
    const summary = summarizeCopilotQuota({
      copilotPlan: "enterprise",
      resetDate: "2026-12-31T23:59:59Z",
      tokenBasedBilling: true,
      chat: {
        percentRemaining: 100,
        percentUsed: 0,
        unlimited: true,
        overagePermitted: false,
        overageCount: null,
        entitlement: null,
        used: null,
        quotaRemaining: null,
      },
      completions: {
        percentRemaining: 100,
        percentUsed: 0,
        unlimited: true,
        overagePermitted: false,
        overageCount: null,
        entitlement: null,
        used: null,
        quotaRemaining: null,
      },
      premiumInteractions: {
        percentRemaining: 72.4,
        percentUsed: 27.6,
        unlimited: false,
        overagePermitted: false,
        overageCount: null,
        entitlement: 1000,
        used: 276,
        quotaRemaining: 724,
      },
    })!;

    expect(summary.label).toBe("Credits");
    expect(summary.percentUsed).toBe(27.6);
    expect(summary.compactText).toBe("Credits 28%");
    expect(summary.tone).toBe("normal");
    expect(summary.resetDateLabel).toBe("Resets Dec 31, 2026");
    expect(summary.tooltip).toContain("Credits: 28% (276/1,000)");
    expect(summary.tooltip).toContain("Chat: Unlimited");
  });

  it("flags warning (>=70%) and danger (>=90%) usage tones", () => {
    const warn = summarizeCopilotQuota({
      copilotPlan: "pro",
      resetDate: null,
      tokenBasedBilling: true,
      premiumInteractions: {
        percentRemaining: 25,
        percentUsed: 75,
        unlimited: false,
        overagePermitted: false,
        overageCount: null,
        entitlement: 300,
        used: 225,
        quotaRemaining: 75,
      },
      chat: null,
      completions: null,
    })!;
    expect(warn.tone).toBe("warn");

    const danger = summarizeCopilotQuota({
      copilotPlan: "pro",
      resetDate: null,
      tokenBasedBilling: true,
      premiumInteractions: {
        percentRemaining: 5,
        percentUsed: 95,
        unlimited: false,
        overagePermitted: false,
        overageCount: null,
        entitlement: 300,
        used: 285,
        quotaRemaining: 15,
      },
      chat: null,
      completions: null,
    })!;
    expect(danger.tone).toBe("danger");
  });

  it("uses Chat/Completions buckets on Free plans without premium entitlement", () => {
    const freeSummary = summarizeCopilotQuota({
      copilotPlan: "free",
      resetDate: "2027-01-01",
      tokenBasedBilling: false,
      premiumInteractions: {
        percentRemaining: 0,
        percentUsed: 100,
        unlimited: false,
        overagePermitted: false,
        overageCount: null,
        entitlement: null,
        used: null,
        quotaRemaining: null,
      },
      chat: {
        percentRemaining: 60,
        percentUsed: 40,
        unlimited: false,
        overagePermitted: false,
        overageCount: null,
        entitlement: 50,
        used: 20,
        quotaRemaining: 30,
      },
      completions: {
        percentRemaining: 80,
        percentUsed: 20,
        unlimited: false,
        overagePermitted: false,
        overageCount: null,
        entitlement: 2000,
        used: 400,
        quotaRemaining: 1600,
      },
    })!;

    expect(freeSummary.label).toBe("Chat");
    expect(freeSummary.compactText).toBe("Chat 40%");
    expect(freeSummary.buckets.map((b) => b.label)).toEqual([
      "Chat",
      "Completions",
    ]);
  });
});

describe("formatMessageCredits", () => {
  it("formats actual turn credits when available and falls back to model multiplier", () => {
    expect(formatMessageCredits({})).toBeNull();

    const actual = formatMessageCredits({
      creditsUsed: 1,
      billingMultiplier: 1,
      modelName: "Claude Sonnet 4",
    });
    expect(actual?.label).toBe("1 credit");
    expect(actual?.tooltip).toContain("Claude Sonnet 4");
    expect(actual?.tooltip).toContain("Credits used: 1");

    const fractional = formatMessageCredits({
      creditsUsed: 0.33,
      modelName: "Claude Haiku 4.5",
    });
    expect(fractional?.label).toBe("0.33 credits");

    const zeroIncluded = formatMessageCredits({
      billingMultiplier: 0,
      modelName: "GPT-4.1",
    });
    expect(zeroIncluded?.label).toBe("0 credits");
    expect(zeroIncluded?.tooltip).toBe("GPT-4.1 · Rate: 0x");
  });
});
