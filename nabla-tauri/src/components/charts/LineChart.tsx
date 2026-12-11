"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Camera, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { exportNodePng } from "./exportPng";

/** `[x, y]`. A non-finite y breaks the line. */
export type Point = [number, number];

export interface ChartSeries {
  id: string;
  /** Shown in the tooltip. */
  label: string;
  color: string;
  /** SVG stroke-dasharray, e.g. "6 4". */
  dash?: string;
  points: Point[];
}

export interface LegendItem {
  label: string;
  color: string;
  dash?: string;
  /** Swatch instead of a line key (used for phase colors). */
  swatch?: boolean;
}

export interface ChartMarker {
  x: number;
  y: number;
  label: string;
  color: string;
}

export interface LineChartProps {
  title: string;
  /** Used for the PNG file name. */
  fileStem: string;
  xLabel: string;
  yLabel: string;
  series: ChartSeries[];
  legend?: LegendItem[];
  markers?: ChartMarker[];
  /** Vertical reference lines (e.g. burnout). */
  vLines?: { x: number; label: string }[];
  note?: string;
  formatX?: (x: number) => string;
  formatY?: (y: number) => string;
  className?: string;
}

const MARGIN = { top: 30, right: 20, bottom: 40, left: 60 };

/** Round "nice" tick values covering [min, max]. */
export function niceTicks(min: number, max: number, target = 6): number[] {
  const span = max - min || 1;
  const raw = span / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= target) ?? 10 * mag;
  const ticks: number[] = [];
  for (let v = Math.ceil(min / step - 1e-9) * step; v <= max + step * 1e-9; v += step) {
    ticks.push(Number((Math.round(v / step) * step).toPrecision(12)));
  }
  return ticks;
}

function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize({ width, height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

/** Nearest point by x, or null if x is outside the series' x-range. */
function nearestByX(points: Point[], x: number): Point | null {
  let best: Point | null = null;
  let bestD = Infinity;
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of points) {
    if (!Number.isFinite(p[1])) continue;
    if (p[0] < lo) lo = p[0];
    if (p[0] > hi) hi = p[0];
    const d = Math.abs(p[0] - x);
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  if (!best || x < lo || x > hi) return null;
  return best;
}

export function LineKey({ color, dash, swatch }: { color: string; dash?: string; swatch?: boolean }) {
  if (swatch) return <span className="inline-block size-2.5 rounded-[3px]" style={{ background: color }} />;
  return (
    <svg width={18} height={6} className="shrink-0" aria-hidden>
      <line x1={1} x2={17} y1={3} y2={3} stroke={color} strokeWidth={2} strokeDasharray={dash} strokeLinecap="round" />
    </svg>
  );
}

const defaultFormat = (v: number) => {
  const a = Math.abs(v);
  return v.toLocaleString(undefined, { maximumFractionDigits: a >= 100 ? 1 : a >= 1 ? 2 : 3 });
};

export default function LineChart({
  title,
  fileStem,
  xLabel,
  yLabel,
  series,
  legend,
  markers = [],
  vLines = [],
  note,
  formatX = defaultFormat,
  formatY = defaultFormat,
  className,
}: LineChartProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [plotRef, { width, height }] = useSize<HTMLDivElement>();
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [isCapturing, setIsCapturing] = useState(false);

  const domain = useMemo(() => {
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const s of series) {
      for (const [x, y] of s.points) {
        if (!Number.isFinite(y)) continue;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
    for (const m of markers) {
      y1 = Math.max(y1, m.y);
    }
    if (!Number.isFinite(x0)) return { x0: 0, x1: 1, y0: 0, y1: 1, xTicks: [0, 1], yTicks: [0, 1] };
    // Always include zero on the y-axis; pad the top a little for labels.
    y0 = Math.min(y0, 0);
    y1 = Math.max(y1, 0);
    const pad = (y1 - y0 || 1) * 0.06;
    const yTicks = niceTicks(y0 < 0 ? y0 - pad : y0, y1 + pad);
    const xTicks = niceTicks(Math.min(x0, 0), x1);
    return {
      x0: Math.min(x0, 0, xTicks[0]),
      x1: Math.max(x1, xTicks[xTicks.length - 1]),
      y0: Math.min(y0, yTicks[0]),
      y1: Math.max(y1, yTicks[yTicks.length - 1]),
      xTicks,
      yTicks,
    };
  }, [series, markers]);

  const innerW = Math.max(width - MARGIN.left - MARGIN.right, 10);
  const innerH = Math.max(height - MARGIN.top - MARGIN.bottom, 10);
  const sx = (x: number) => MARGIN.left + ((x - domain.x0) / (domain.x1 - domain.x0)) * innerW;
  const sy = (y: number) => MARGIN.top + (1 - (y - domain.y0) / (domain.y1 - domain.y0)) * innerH;

  const pathOf = (pts: Point[]) => {
    let d = "";
    let pen = false;
    for (const [x, y] of pts) {
      if (!Number.isFinite(y)) {
        pen = false;
        continue;
      }
      d += `${pen ? "L" : "M"}${sx(x).toFixed(1)},${sy(y).toFixed(1)}`;
      pen = true;
    }
    return d;
  };

  const onPointerMove = (e: React.PointerEvent<SVGRectElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = domain.x0 + ((e.clientX - rect.left) / rect.width) * (domain.x1 - domain.x0);
    setHoverX(Math.min(Math.max(x, domain.x0), domain.x1));
  };

  const hoverRows =
    hoverX == null
      ? []
      : series
          .map((s) => ({ s, p: nearestByX(s.points, hoverX) }))
          .filter((r): r is { s: ChartSeries; p: Point } => r.p != null);
  // Snap the crosshair to the data, not the raw pointer.
  const snapX = hoverRows.length > 0 ? hoverRows[0].p[0] : hoverX;

  const handleSavePng = async () => {
    if (!rootRef.current || isCapturing) return;
    setIsCapturing(true);
    setHoverX(null);
    try {
      await exportNodePng(rootRef.current, fileStem);
    } finally {
      setIsCapturing(false);
    }
  };

  const tooltipLeft = snapX != null ? sx(snapX) : 0;
  const tooltipOnLeft = tooltipLeft > width - 220;

  return (
    <div ref={rootRef} className={className ?? "flex flex-col rounded-lg border border-border bg-card h-80"}>
      <div className="shrink-0 flex items-center gap-3 px-4 pt-3 pb-1">
        <h4 className="text-sm font-semibold truncate">{title}</h4>
        {legend && legend.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {legend.map((l) => (
              <span key={l.label} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <LineKey color={l.color} dash={l.dash} swatch={l.swatch} />
                {l.label}
              </span>
            ))}
          </div>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          className="no-screenshot ml-auto shrink-0"
          title="Save this chart as PNG"
          onClick={handleSavePng}
          disabled={isCapturing}
        >
          {isCapturing ? <Loader2 className="animate-spin" /> : <Camera />}
        </Button>
      </div>

      <div ref={plotRef} className="flex-1 min-h-0 relative">
        {width > 0 && height > 0 && (
          <svg width={width} height={height} className="block select-none" role="img" aria-label={title}>
            <g className="text-muted-foreground">
              {domain.yTicks.map((v) => (
                <g key={`y${v}`}>
                  <line
                    x1={MARGIN.left}
                    x2={MARGIN.left + innerW}
                    y1={sy(v)}
                    y2={sy(v)}
                    stroke="currentColor"
                    strokeOpacity={v === 0 ? 0.45 : 0.12}
                  />
                  <text x={MARGIN.left - 8} y={sy(v)} dy="0.32em" textAnchor="end" fontSize={11} fill="currentColor">
                    {v.toLocaleString()}
                  </text>
                </g>
              ))}
              {domain.xTicks.map((v) => (
                <g key={`x${v}`}>
                  <line
                    x1={sx(v)}
                    x2={sx(v)}
                    y1={MARGIN.top}
                    y2={MARGIN.top + innerH}
                    stroke="currentColor"
                    strokeOpacity={0.06}
                  />
                  <text x={sx(v)} y={MARGIN.top + innerH + 16} textAnchor="middle" fontSize={11} fill="currentColor">
                    {v.toLocaleString()}
                  </text>
                </g>
              ))}
              <text x={MARGIN.left + innerW / 2} y={height - 6} textAnchor="middle" fontSize={11} fill="currentColor">
                {xLabel}
              </text>
              <text
                transform={`translate(13 ${MARGIN.top + innerH / 2}) rotate(-90)`}
                textAnchor="middle"
                fontSize={11}
                fill="currentColor"
              >
                {yLabel}
              </text>
            </g>

            {vLines.map((v) => (
              <g key={`v${v.label}`} className="text-muted-foreground">
                <line
                  x1={sx(v.x)}
                  x2={sx(v.x)}
                  y1={MARGIN.top}
                  y2={MARGIN.top + innerH}
                  stroke="currentColor"
                  strokeOpacity={0.5}
                  strokeDasharray="2 3"
                />
                <text x={sx(v.x) + 4} y={MARGIN.top + innerH - 5} fontSize={10} fill="currentColor" className="stroke-card" strokeWidth={3} paintOrder="stroke">
                  {v.label}
                </text>
              </g>
            ))}

            {series.map((s) => (
              <path
                key={s.id}
                d={pathOf(s.points)}
                fill="none"
                stroke={s.color}
                strokeWidth={2}
                strokeDasharray={s.dash}
                strokeLinejoin="round"
                strokeLinecap={s.dash ? "butt" : "round"}
              />
            ))}

            {markers.map((m) => (
              <g key={`m${m.label}`}>
                <circle cx={sx(m.x)} cy={sy(m.y)} r={4.5} fill={m.color} className="stroke-card" strokeWidth={2} />
                <text x={sx(m.x)} y={sy(m.y) - 10} textAnchor="middle" fontSize={11} className="fill-foreground stroke-card" strokeWidth={3} paintOrder="stroke">
                  {m.label}
                </text>
              </g>
            ))}

            {snapX != null && (
              <g pointerEvents="none">
                <line
                  x1={sx(snapX)}
                  x2={sx(snapX)}
                  y1={MARGIN.top}
                  y2={MARGIN.top + innerH}
                  className="stroke-foreground"
                  strokeOpacity={0.35}
                />
                {hoverRows.map(({ s, p }) => (
                  <circle
                    key={`hv-${s.id}`}
                    cx={sx(p[0])}
                    cy={sy(p[1])}
                    r={3.5}
                    fill={s.color}
                    className="stroke-card"
                    strokeWidth={2}
                  />
                ))}
              </g>
            )}

            <rect
              x={MARGIN.left}
              y={MARGIN.top}
              width={innerW}
              height={innerH}
              fill="transparent"
              onPointerMove={onPointerMove}
              onPointerLeave={() => setHoverX(null)}
            />
          </svg>
        )}

        {snapX != null && hoverRows.length > 0 && (
          <div
            className="absolute z-10 pointer-events-none rounded-md border border-border bg-popover text-popover-foreground shadow-md px-3 py-2 text-xs"
            style={{
              top: MARGIN.top + 4,
              left: tooltipOnLeft ? undefined : tooltipLeft + 12,
              right: tooltipOnLeft ? width - tooltipLeft + 12 : undefined,
            }}
          >
            <div className="text-muted-foreground mb-1 tabular-nums whitespace-nowrap">
              {xLabel.replace(/\s*\[.*\]$/, "")} = {formatX(snapX)}
            </div>
            {hoverRows.map(({ s, p }) => (
              <div key={s.id} className="flex items-center gap-2 whitespace-nowrap">
                <LineKey color={s.color} dash={s.dash} />
                <span className="font-semibold tabular-nums">{formatY(p[1])}</span>
                <span className="text-muted-foreground">{s.label}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {note && <p className="shrink-0 px-4 pb-2 text-[11px] text-muted-foreground">{note}</p>}
    </div>
  );
}
