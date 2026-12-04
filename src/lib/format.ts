const BYTES_PER_TIB = 1024 ** 4;

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) {
    return "—";
  }
  if (bytes === 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  const abs = Math.abs(bytes);
  const exp = Math.min(Math.floor(Math.log(abs) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exp;
  const decimals = exp === 0 ? 0 : value >= 100 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[exp]}`;
}

export function estimateCostUsd(
  bytesProcessed: number | null | undefined,
  costPerTibUsd = 6.25
): number {
  if (!bytesProcessed || bytesProcessed <= 0 || costPerTibUsd <= 0) {
    return 0;
  }
  return (bytesProcessed / BYTES_PER_TIB) * costPerTibUsd;
}

export function formatCostUsd(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || Number.isNaN(usd)) {
    return "—";
  }
  if (usd === 0) return "$0.00";
  if (usd < 0.0001) return "<$0.0001";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) {
    return "—";
  }
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(2)} s`;
  const mins = Math.floor(seconds / 60);
  const remSec = (seconds % 60).toFixed(1);
  return `${mins}m ${remSec}s`;
}

export function buildBigQueryConsoleJobUrl(
  projectId: string,
  location: string | null | undefined,
  jobId: string
): string {
  const loc = location?.trim() || "US";
  return `https://console.cloud.google.com/bigquery?project=${encodeURIComponent(projectId)}&j=bq:${encodeURIComponent(loc)}:${encodeURIComponent(jobId)}&page=queryresults`;
}
