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
