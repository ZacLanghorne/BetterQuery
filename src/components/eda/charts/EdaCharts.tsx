import { useState } from "react";
import {
  chooseGroupByChartKind,
  formatEdaNumber,
  formatEdaPercent,
} from "../../../lib/eda-helpers";
import type {
  CategoryFrequency,
  EdaGroupByDimension,
  EdaGroupByMetric,
  HistogramBin,
  TimeSeriesBucket,
} from "../../../types/ipc";

interface MiniSparkChartProps {
  bins?: HistogramBin[];
  categories?: CategoryFrequency[];
  className?: string;
  onSelectCategory?: (value: string) => void;
}

export function MiniSparkChart({
  bins,
  categories,
  className = "",
  onSelectCategory,
}: MiniSparkChartProps) {
  if (bins && bins.length > 0) {
    const maxCount = Math.max(1, ...bins.map((b) => b.count));
    return (
      <div
        className={`flex h-7 items-end gap-[2px] ${className}`}
        aria-label="Distribution preview"
      >
        {bins.map((bin, idx) => {
          const hPct = bin.count > 0 ? Math.max(10, (bin.count / maxCount) * 100) : 4;
          return (
            <div
              key={`${idx}-${bin.low}`}
              title={`${formatEdaNumber(bin.low)} – ${formatEdaNumber(bin.high)}: ${bin.count.toLocaleString()} rows`}
              style={{ height: `${hPct}%` }}
              className={`min-w-0 flex-1 rounded-t-[1px] ${
                bin.count > 0 ? "bg-sky-500/75" : "bg-zinc-800/70"
              }`}
            />
          );
        })}
      </div>
    );
  }

  if (categories && categories.length > 0) {
    const slice = categories.slice(0, 6);
    const maxCount = Math.max(1, ...slice.map((c) => c.count));
    return (
      <div className={`space-y-1 ${className}`}>
        {slice.slice(0, 3).map((item, idx) => {
          const widthPct = Math.max(4, (item.count / maxCount) * 100);
          return (
            <div
              key={`${idx}-${item.value}`}
              onClick={
                onSelectCategory
                  ? (e) => {
                      e.stopPropagation();
                      onSelectCategory(item.value);
                    }
                  : undefined
              }
              className={`flex items-center gap-1.5 rounded px-0.5 text-[10px] ${
                onSelectCategory
                  ? "cursor-pointer hover:bg-zinc-800/80"
                  : ""
              }`}
              title={`${item.value}: ${item.count.toLocaleString()} (${formatEdaPercent(item.pct)})${onSelectCategory ? " — click to filter" : ""}`}
            >
              <span className="w-20 truncate font-mono-code text-zinc-300">
                {item.value || "(empty)"}
              </span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-800">
                <div
                  style={{ width: `${widthPct}%` }}
                  className="h-full rounded-full bg-violet-500/80"
                />
              </div>
              <span className="w-9 shrink-0 text-right tabular-nums text-zinc-400">
                {formatEdaPercent(item.pct)}
              </span>
            </div>
          );
        })}
      </div>
    );
  }

  return null;
}

export function HistogramChart({
  bins,
  onSelectBin,
}: {
  bins: HistogramBin[];
  onSelectBin?: (bin: HistogramBin) => void;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (bins.length === 0) {
    return (
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 px-3 py-6 text-center text-xs text-zinc-500">
        No numeric histogram bins available.
      </div>
    );
  }

  const maxCount = Math.max(1, ...bins.map((b) => b.count));
  const width = 460;
  const height = 150;
  const padX = 8;
  const padTop = 10;
  const padBottom = 22;
  const plotH = height - padTop - padBottom;
  const barSlot = (width - padX * 2) / bins.length;
  const barWidth = Math.max(2, barSlot - 2);
  const hovered = hoveredIdx !== null ? bins[hoveredIdx] : null;
  const firstLow = bins[0]?.low;
  const lastHigh = bins[bins.length - 1]?.high;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[11px] text-zinc-400">
        <span>Histogram ({bins.length} bins)</span>
        <span className="tabular-nums text-zinc-300">
          {hovered
            ? `[${formatEdaNumber(hovered.low)}, ${formatEdaNumber(hovered.high)}]: ${hovered.count.toLocaleString()}`
            : `Range ${formatEdaNumber(firstLow)} to ${formatEdaNumber(lastHigh)}`}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-38 w-full overflow-visible rounded-lg border border-zinc-800/80 bg-zinc-900/40"
        role="img"
        aria-label="Histogram"
      >
        {bins.map((bin, idx) => {
          const barH = bin.count > 0 ? Math.max(3, (bin.count / maxCount) * plotH) : 1;
          const x = padX + idx * barSlot;
          const y = padTop + (plotH - barH);
          const isHovered = hoveredIdx === idx;
          return (
            <g
              key={`${idx}-${bin.low}`}
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
              onClick={() => onSelectBin?.(bin)}
              className={onSelectBin ? "cursor-pointer" : undefined}
            >
              <rect
                x={x}
                y={padTop}
                width={barSlot}
                height={plotH}
                fill="transparent"
              />
              <rect
                x={x + 1}
                y={y}
                width={barWidth}
                height={barH}
                rx={1.5}
                className={
                  isHovered
                    ? "fill-sky-400"
                    : bin.count > 0
                      ? "fill-sky-500/80"
                      : "fill-zinc-800"
                }
              />
            </g>
          );
        })}
        <text
          x={padX}
          y={height - 6}
          className="fill-zinc-500 text-[10px]"
        >
          {formatEdaNumber(firstLow)}
        </text>
        <text
          x={width - padX}
          y={height - 6}
          textAnchor="end"
          className="fill-zinc-500 text-[10px]"
        >
          {formatEdaNumber(lastHigh)}
        </text>
      </svg>
    </div>
  );
}

export function HorizontalBarChart({
  items,
  otherCount = 0,
  totalNonNull,
  onSelectCategory,
}: {
  items: CategoryFrequency[];
  otherCount?: number;
  totalNonNull: number;
  onSelectCategory?: (value: string) => void;
}) {
  if (items.length === 0 && otherCount === 0) {
    return (
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 px-3 py-6 text-center text-xs text-zinc-500">
        No categorical values observed.
      </div>
    );
  }

  const maxCount = Math.max(
    1,
    ...items.map((i) => i.count),
    otherCount > 0 ? otherCount : 0
  );

  return (
    <div className="space-y-1.5">
      {items.map((item, idx) => {
        const widthPct = Math.max(3, (item.count / maxCount) * 100);
        return (
          <div
            key={`${idx}-${item.value}`}
            onClick={() => onSelectCategory?.(item.value)}
            title={
              onSelectCategory
                ? `Click to filter by ${item.value || "(empty)"}`
                : undefined
            }
            className={`space-y-0.5 rounded px-1 py-0.5 text-xs ${
              onSelectCategory
                ? "cursor-pointer transition hover:bg-zinc-800/70"
                : ""
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className="min-w-0 truncate font-mono-code text-zinc-200"
                title={item.value}
              >
                {item.value === "" ? "(empty string)" : item.value}
              </span>
              <span className="shrink-0 tabular-nums text-[11px] text-zinc-400">
                {item.count.toLocaleString()} ({formatEdaPercent(item.pct)})
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-zinc-800/80">
              <div
                style={{ width: `${widthPct}%` }}
                className="h-full rounded-full bg-violet-500/80"
              />
            </div>
          </div>
        );
      })}
      {otherCount > 0 && (
        <div className="space-y-0.5 pt-1 text-xs">
          <div className="flex items-center justify-between gap-2 text-zinc-400">
            <span className="italic">Other values</span>
            <span className="shrink-0 tabular-nums text-[11px]">
              {otherCount.toLocaleString()} (
              {formatEdaPercent(
                totalNonNull > 0 ? (otherCount / totalNonNull) * 100 : 0
              )}
              )
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-zinc-800/80">
            <div
              style={{ width: `${Math.max(3, (otherCount / maxCount) * 100)}%` }}
              className="h-full rounded-full bg-zinc-600/80"
            />
          </div>
        </div>
      )}
    </div>
  );
}

export function TimeSeriesChart({
  series,
  granularity,
}: {
  series: TimeSeriesBucket[];
  granularity?: string | null;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (series.length === 0) {
    return (
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 px-3 py-6 text-center text-xs text-zinc-500">
        No temporal trend points available.
      </div>
    );
  }

  const maxCount = Math.max(1, ...series.map((s) => s.count));
  const width = 460;
  const height = 140;
  const padX = 8;
  const padTop = 10;
  const padBottom = 22;
  const plotH = height - padTop - padBottom;
  const slot = (width - padX * 2) / series.length;
  const barW = Math.max(2, slot - 1.5);
  const hovered = hoveredIdx !== null ? series[hoveredIdx] : null;
  const firstLabel = series[0]?.bucket ?? "";
  const lastLabel = series[series.length - 1]?.bucket ?? "";

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[11px] text-zinc-400">
        <span>
          Time Distribution
          {granularity ? ` (${granularity})` : ""}
        </span>
        <span className="tabular-nums text-zinc-300">
          {hovered
            ? `${hovered.bucket}: ${hovered.count.toLocaleString()} rows`
            : `${series.length} buckets`}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-36 w-full overflow-visible rounded-lg border border-zinc-800/80 bg-zinc-900/40"
        role="img"
        aria-label="Time series distribution"
      >
        {series.map((point, idx) => {
          const barH = point.count > 0 ? Math.max(3, (point.count / maxCount) * plotH) : 1;
          const x = padX + idx * slot;
          const y = padTop + (plotH - barH);
          const isHovered = hoveredIdx === idx;
          return (
            <g
              key={`${idx}-${point.bucket}`}
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
            >
              <rect
                x={x}
                y={padTop}
                width={slot}
                height={plotH}
                fill="transparent"
              />
              <rect
                x={x + 0.5}
                y={y}
                width={barW}
                height={barH}
                rx={1.5}
                className={isHovered ? "fill-emerald-400" : "fill-emerald-500/75"}
              />
            </g>
          );
        })}
        <text x={padX} y={height - 6} className="fill-zinc-500 text-[10px]">
          {firstLabel}
        </text>
        <text
          x={width - padX}
          y={height - 6}
          textAnchor="end"
          className="fill-zinc-500 text-[10px]"
        >
          {lastLabel}
        </text>
      </svg>
    </div>
  );
}

export function BoolProportionalBar({
  trueCount,
  falseCount,
  nullCount,
  onSelectValue,
}: {
  trueCount: number;
  falseCount: number;
  nullCount: number;
  onSelectValue?: (val: "true" | "false" | "null") => void;
}) {
  const total = Math.max(1, trueCount + falseCount + nullCount);
  const tPct = (trueCount / total) * 100;
  const fPct = (falseCount / total) * 100;
  const nPct = (nullCount / total) * 100;

  return (
    <div className="space-y-2">
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-zinc-800">
        {trueCount > 0 && (
          <div
            onClick={() => onSelectValue?.("true")}
            style={{ width: `${tPct}%` }}
            className={`bg-emerald-500/85 ${onSelectValue ? "cursor-pointer hover:brightness-110" : ""}`}
            title={`TRUE: ${trueCount.toLocaleString()} (${formatEdaPercent(tPct)})`}
          />
        )}
        {falseCount > 0 && (
          <div
            onClick={() => onSelectValue?.("false")}
            style={{ width: `${fPct}%` }}
            className={`bg-amber-500/80 ${onSelectValue ? "cursor-pointer hover:brightness-110" : ""}`}
            title={`FALSE: ${falseCount.toLocaleString()} (${formatEdaPercent(fPct)})`}
          />
        )}
        {nullCount > 0 && (
          <div
            onClick={() => onSelectValue?.("null")}
            style={{ width: `${nPct}%` }}
            className={`bg-zinc-600 ${onSelectValue ? "cursor-pointer hover:brightness-110" : ""}`}
            title={`NULL: ${nullCount.toLocaleString()} (${formatEdaPercent(nPct)})`}
          />
        )}
      </div>
      <div className="flex flex-wrap gap-3 text-[11px] text-zinc-400">
        <button
          type="button"
          onClick={() => onSelectValue?.("true")}
          className={`flex items-center gap-1.5 ${onSelectValue ? "hover:text-zinc-200" : "cursor-default"}`}
        >
          <span className="h-2 w-2 rounded-full bg-emerald-500" />
          TRUE: {trueCount.toLocaleString()} ({formatEdaPercent(tPct)})
        </button>
        <button
          type="button"
          onClick={() => onSelectValue?.("false")}
          className={`flex items-center gap-1.5 ${onSelectValue ? "hover:text-zinc-200" : "cursor-default"}`}
        >
          <span className="h-2 w-2 rounded-full bg-amber-500" />
          FALSE: {falseCount.toLocaleString()} ({formatEdaPercent(fPct)})
        </button>
        <button
          type="button"
          onClick={() => onSelectValue?.("null")}
          className={`flex items-center gap-1.5 ${onSelectValue ? "hover:text-zinc-200" : "cursor-default"}`}
        >
          <span className="h-2 w-2 rounded-full bg-zinc-600" />
          NULL: {nullCount.toLocaleString()} ({formatEdaPercent(nPct)})
        </button>
      </div>
    </div>
  );
}

const CHART_SERIES_COLORS = [
  "bg-sky-500/85",
  "bg-violet-500/85",
  "bg-emerald-500/85",
  "bg-amber-500/85",
];

function toNum(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (typeof v === "string") {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

export function GroupByChart({
  dimensions,
  metrics,
  rows,
  onClickDimension,
}: {
  dimensions: EdaGroupByDimension[];
  metrics: EdaGroupByMetric[];
  rows: unknown[][];
  onClickDimension?: (dim: EdaGroupByDimension, rawValue: string) => void;
}) {
  const autoKind = chooseGroupByChartKind(dimensions, metrics, rows.length);
  const [modeOverride, setModeOverride] = useState<
    "auto" | "bar" | "time_series" | "hide"
  >("auto");
  const [selectedMetricIdx, setSelectedMetricIdx] = useState(0);

  if (autoKind === "none" || rows.length === 0) return null;

  const effMetricIdx = Math.min(selectedMetricIdx, metrics.length - 1);
  const metricColIdx = dimensions.length + effMetricIdx;
  const activeMetric = metrics[effMetricIdx];
  const firstDim = dimensions[0];
  const effectiveKind =
    modeOverride === "hide"
      ? "hide"
      : modeOverride === "auto"
        ? autoKind
        : modeOverride;

  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-zinc-200">
            Chart: {activeMetric?.alias ?? "Value"}
          </span>
          {metrics.length > 1 && effectiveKind !== "grouped_bar" && (
            <select
              value={effMetricIdx}
              onChange={(e) => setSelectedMetricIdx(Number(e.target.value))}
              className="rounded border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 text-[11px] text-zinc-200 outline-none"
            >
              {metrics.map((m, idx) => (
                <option key={m.id} value={idx}>
                  {m.alias}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="flex items-center gap-1 text-[11px]">
          {(["auto", "bar", "time_series", "hide"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setModeOverride(m)}
              className={`rounded px-2 py-0.5 capitalize transition ${
                modeOverride === m
                  ? "bg-sky-600 text-white"
                  : "bg-zinc-900 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {m === "time_series" ? "Trend" : m}
            </button>
          ))}
        </div>
      </div>

      {effectiveKind === "hide" ? null : effectiveKind === "time_series" ? (
        <TimeSeriesChart
          granularity={firstDim?.timeGrain ?? null}
          series={rows
            .slice(0, 60)
            .map((r) => ({
              bucket: String(r[0] ?? "NULL"),
              count: Math.max(0, Math.round(toNum(r[metricColIdx]))),
            }))
            .sort((a, b) => a.bucket.localeCompare(b.bucket))}
        />
      ) : effectiveKind === "grouped_bar" ? (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-3 text-[11px] text-zinc-400">
            {metrics.slice(0, 4).map((m, idx) => (
              <span key={m.id} className="flex items-center gap-1.5">
                <span
                  className={`h-2 w-2 rounded-full ${CHART_SERIES_COLORS[idx % CHART_SERIES_COLORS.length]}`}
                />
                {m.alias}
              </span>
            ))}
          </div>
          {(() => {
            const topRows = rows.slice(0, 15);
            const metricSlice = metrics.slice(0, 4);
            const maxVal = Math.max(
              1,
              ...topRows.flatMap((r) =>
                metricSlice.map((_, mIdx) =>
                  Math.abs(toNum(r[dimensions.length + mIdx]))
                )
              )
            );
            return topRows.map((row, rIdx) => {
              const label = dimensions
                .map((_, dIdx) => String(row[dIdx] ?? "NULL"))
                .join(" · ");
              const canFilter = firstDim && row[0] !== null && row[0] !== undefined;
              return (
                <div
                  key={rIdx}
                  onClick={() => {
                    if (canFilter && onClickDimension) {
                      onClickDimension(firstDim, String(row[0]));
                    }
                  }}
                  className={`space-y-1 rounded px-1 py-0.5 text-xs ${
                    canFilter && onClickDimension
                      ? "cursor-pointer hover:bg-zinc-800/70"
                      : ""
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="truncate font-mono-code text-zinc-200">
                      {label}
                    </span>
                    <span className="shrink-0 tabular-nums text-zinc-400">
                      {metricSlice
                        .map((_, mIdx) =>
                          formatEdaNumber(toNum(row[dimensions.length + mIdx]))
                        )
                        .join(" / ")}
                    </span>
                  </div>
                  <div className="space-y-0.5">
                    {metricSlice.map((m, mIdx) => {
                      const val = Math.abs(toNum(row[dimensions.length + mIdx]));
                      const pct = Math.max(2, (val / maxVal) * 100);
                      return (
                        <div
                          key={m.id}
                          className="h-1.5 overflow-hidden rounded-full bg-zinc-800"
                        >
                          <div
                            style={{ width: `${pct}%` }}
                            className={`h-full rounded-full ${CHART_SERIES_COLORS[mIdx % CHART_SERIES_COLORS.length]}`}
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            });
          })()}
        </div>
      ) : (
        (() => {
          const topRows = rows.slice(0, 20);
          const totalSum = Math.max(
            1,
            topRows.reduce((acc, r) => acc + Math.max(0, toNum(r[metricColIdx])), 0)
          );
          const items: CategoryFrequency[] = topRows.map((r) => {
            const count = Math.max(0, toNum(r[metricColIdx]));
            const label = dimensions
              .map((_, dIdx) => String(r[dIdx] ?? "NULL"))
              .join(" · ");
            return {
              value: label,
              count,
              pct: (count / totalSum) * 100,
            };
          });
          return (
            <HorizontalBarChart
              items={items}
              totalNonNull={totalSum}
              onSelectCategory={
                firstDim && onClickDimension
                  ? (val) => {
                      const matchedRow = topRows.find(
                        (r) =>
                          dimensions
                            .map((_, dIdx) => String(r[dIdx] ?? "NULL"))
                            .join(" · ") === val
                      );
                      if (matchedRow && matchedRow[0] !== null && matchedRow[0] !== undefined) {
                        onClickDimension(firstDim, String(matchedRow[0]));
                      }
                    }
                  : undefined
              }
            />
          );
        })()
      )}
    </div>
  );
}
