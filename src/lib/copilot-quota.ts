import type { CopilotQuotaBucket, CopilotQuotaPayload } from "../types/ipc";

export type CopilotQuotaTone = "normal" | "warn" | "danger";

export interface CopilotQuotaBucketSummary {
  label: string;
  percentUsed: number | null;
  unlimited: boolean;
  detail: string;
}

export interface CopilotQuotaSummary {
  label: string;
  percentUsed: number | null;
  compactText: string;
  tone: CopilotQuotaTone;
  resetDateLabel: string | null;
  tooltip: string;
  buckets: CopilotQuotaBucketSummary[];
}

function roundPct(pct: number): number {
  const clamped = Math.max(0, Math.min(100, pct));
  return Math.round(clamped * 10) / 10;
}

function formatResetDate(raw: string | null | undefined): string | null {
  const clean = raw?.trim();
  if (!clean) return null;
  const parsed = new Date(clean);
  if (Number.isNaN(parsed.getTime())) {
    return `Resets ${clean}`;
  }
  const formatted = parsed.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  return `Resets ${formatted}`;
}

function formatBucketDetail(bucket: CopilotQuotaBucket): string {
  if (bucket.unlimited) return "Unlimited";
  const pct = Math.round(roundPct(bucket.percentUsed));
  if (
    bucket.used !== null &&
    bucket.entitlement !== null &&
    bucket.entitlement > 0
  ) {
    const usedText = Number.isInteger(bucket.used)
      ? bucket.used.toLocaleString()
      : bucket.used.toFixed(1);
    const entText = bucket.entitlement.toLocaleString();
    return `${pct}% (${usedText}/${entText})`;
  }
  return `${pct}% used`;
}

function toneForPercent(pct: number | null): CopilotQuotaTone {
  if (pct === null) return "normal";
  if (pct >= 90) return "danger";
  if (pct >= 70) return "warn";
  return "normal";
}

/**
 * Summarizes raw Copilot quota buckets into a subtle credits/quota indicator,
 * preferring metered Premium Interactions ("Credits") on paid/Enterprise plans
 * or Chat/Completions on Free plans.
 */
export function summarizeCopilotQuota(
  quota: CopilotQuotaPayload | null | undefined
): CopilotQuotaSummary | null {
  if (!quota) return null;

  const buckets: CopilotQuotaBucketSummary[] = [];
  if (quota.premiumInteractions) {
    const prem = quota.premiumInteractions;
    const isRelevant =
      prem.unlimited ||
      quota.copilotPlan !== "free" ||
      (prem.entitlement !== null && prem.entitlement > 0);
    if (isRelevant) {
      buckets.push({
        label: "Credits",
        percentUsed: prem.unlimited ? null : roundPct(prem.percentUsed),
        unlimited: prem.unlimited,
        detail: formatBucketDetail(prem),
      });
    }
  }
  if (quota.chat) {
    buckets.push({
      label: "Chat",
      percentUsed: quota.chat.unlimited ? null : roundPct(quota.chat.percentUsed),
      unlimited: quota.chat.unlimited,
      detail: formatBucketDetail(quota.chat),
    });
  }
  if (quota.completions) {
    buckets.push({
      label: "Completions",
      percentUsed: quota.completions.unlimited
        ? null
        : roundPct(quota.completions.percentUsed),
      unlimited: quota.completions.unlimited,
      detail: formatBucketDetail(quota.completions),
    });
  }

  if (buckets.length === 0) return null;

  const metered = buckets.find((b) => !b.unlimited && b.percentUsed !== null);
  const primary = metered ?? buckets[0];
  const percentUsed = primary.unlimited ? null : primary.percentUsed;
  const compactText = primary.unlimited
    ? `${primary.label}: Unlimited`
    : `${primary.label} ${Math.round(percentUsed ?? 0)}%`;

  const resetDateLabel = formatResetDate(quota.resetDate);
  const tooltipLines: string[] = [];
  if (quota.copilotPlan) {
    tooltipLines.push(`GitHub Copilot (${quota.copilotPlan})`);
  } else {
    tooltipLines.push("GitHub Copilot Quota");
  }
  for (const b of buckets) {
    tooltipLines.push(`${b.label}: ${b.detail}`);
  }
  if (resetDateLabel) {
    tooltipLines.push(resetDateLabel);
  }
  tooltipLines.push("Click to refresh quota");

  return {
    label: primary.label,
    percentUsed,
    compactText,
    tone: toneForPercent(percentUsed),
    resetDateLabel,
    tooltip: tooltipLines.join("\n"),
    buckets,
  };
}

function formatCreditNumber(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  if (Number.isInteger(rounded)) return String(rounded);
  return String(Number(rounded.toFixed(2)));
}

/**
 * Formats subtle per-message Copilot credit usage for display on assistant turns,
 * preferring actual turn `creditsUsed` returned by the language server and falling
 * back to the model's `billingMultiplier` when turn credits are unavailable.
 */
export function formatMessageCredits(info: {
  creditsUsed?: number | null;
  billingMultiplier?: number | null;
  modelName?: string | null;
}): { label: string; tooltip: string } | null {
  const hasActual =
    typeof info.creditsUsed === "number" &&
    Number.isFinite(info.creditsUsed) &&
    info.creditsUsed >= 0;
  const hasMult =
    typeof info.billingMultiplier === "number" &&
    Number.isFinite(info.billingMultiplier) &&
    info.billingMultiplier >= 0;

  if (!hasActual && !hasMult) {
    return null;
  }

  const amount = hasActual
    ? (info.creditsUsed as number)
    : (info.billingMultiplier as number);
  const formatted = formatCreditNumber(amount);
  const unit = amount === 1 ? "credit" : "credits";
  const label = `${formatted} ${unit}`;

  const parts: string[] = [];
  if (info.modelName?.trim()) {
    parts.push(info.modelName.trim());
  }
  if (hasActual) {
    parts.push(`Credits used: ${formatted}`);
    if (hasMult) {
      parts.push(`Multiplier: ${formatCreditNumber(info.billingMultiplier as number)}x`);
    }
  } else if (hasMult) {
    parts.push(`Rate: ${formatCreditNumber(info.billingMultiplier as number)}x`);
  }

  return {
    label,
    tooltip: parts.join(" · "),
  };
}
