import { useState } from "react";
import { formatEdaNumber, formatEdaPercent } from "../../../lib/eda-helpers";
import type {
  CategoryFrequency,
  HistogramBin,
  TimeSeriesBucket,
} from "../../../types/ipc";

interface MiniSparkChartProps {
  bins?: HistogramBin[];
  categories?: CategoryFrequency[];
  className?: string;
}

export function MiniSparkChart({
  bins,
  categories,
  className = "",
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
              className="flex items-center gap-1.5 text-[10px]"
              title={`${item.value}: ${item.count.toLocaleString()} (${formatEdaPercent(item.pct)})`}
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

export function HistogramChart({ bins }: { bins: HistogramBin[] }) {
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
}: {
  items: CategoryFrequency[];
  otherCount?: number;
  totalNonNull: number;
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
          <div key={`${idx}-${item.value}`} className="space-y-0.5 text-xs">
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
}: {
  trueCount: number;
  falseCount: number;
  nullCount: number;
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
            style={{ width: `${tPct}%` }}
            className="bg-emerald-500/85"
            title={`TRUE: ${trueCount.toLocaleString()} (${formatEdaPercent(tPct)})`}
          />
        )}
        {falseCount > 0 && (
          <div
            style={{ width: `${fPct}%` }}
            className="bg-amber-500/80"
            title={`FALSE: ${falseCount.toLocaleString()} (${formatEdaPercent(fPct)})`}
          />
        )}
        {nullCount > 0 && (
          <div
            style={{ width: `${nPct}%` }}
            className="bg-zinc-600"
            title={`NULL: ${nullCount.toLocaleString()} (${formatEdaPercent(nPct)})`}
          />
        )}
      </div>
      <div className="flex flex-wrap gap-3 text-[11px] text-zinc-400">
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-emerald-500" />
          TRUE: {trueCount.toLocaleString()} ({formatEdaPercent(tPct)})
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-amber-500" />
          FALSE: {falseCount.toLocaleString()} ({formatEdaPercent(fPct)})
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-zinc-600" />
          NULL: {nullCount.toLocaleString()} ({formatEdaPercent(nPct)})
        </span>
      </div>
    </div>
  );
}
