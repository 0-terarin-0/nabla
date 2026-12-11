"use client";

import { useMemo, useRef, useState } from "react";
import { useTheme } from "next-themes";
import { Images, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import LineChart, { type ChartSeries, type LegendItem, type Point } from "./LineChart";
import { exportNodePng } from "./exportPng";

/** Mirrors `nabla_core::flight_data::FlightData`. */
export interface FlightData {
  burnout_time: number;
  apogee: [number, number];
  time: number[];
  altitude: number[];
  downrange: number[];
  vel_body: [number[], number[], number[]];
  acc_body: [number[], number[], number[]];
  dynamic_pressure: number[];
  aoa: number[];
  sideslip: number[];
  mach: number[];
  air_speed: number[];
  parachute_time: number[];
  parachute_altitude: number[];
}

// Validated categorical slots 1–3 (blue, orange, aqua), stepped per theme.
// Phase is encoded by color (miniQuabla convention); axes X/Y/Z by dash pattern.
const PALETTE = {
  light: { coast: "#2a78d6", burn: "#eb6834", para: "#1baf7a" },
  dark: { coast: "#3987e5", burn: "#d95926", para: "#199e70" },
} as const;

const DASH = { X: undefined, Y: "6 4", Z: "8 3 2 3" } as const;
const AXES = ["X", "Y", "Z"] as const;

/** AoA/sideslip are geometrically undefined at (near) zero airspeed, e.g. on the rail at t=0. */
const MIN_AIRSPEED_FOR_ANGLES = 1.0;

/** Split one quantity into burning/coasting point lists sharing the boundary sample. */
function splitByBurn(xs: number[], ys: number[], time: number[], burnout: number) {
  let lastBurn = -1;
  for (let i = 0; i < time.length; i++) if (time[i] <= burnout) lastBurn = i;
  const pts: Point[] = xs.map((x, i) => [x, ys[i]]);
  return {
    burn: lastBurn >= 0 ? pts.slice(0, lastBurn + 1) : [],
    coast: pts.slice(Math.max(lastBurn, 0)),
  };
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider whitespace-nowrap">{label}</div>
      <div className="text-lg font-semibold tabular-nums leading-tight whitespace-nowrap">{value}</div>
      {sub && <div className="text-xs text-muted-foreground tabular-nums whitespace-nowrap">{sub}</div>}
    </div>
  );
}

const argMax = (a: number[]) => a.reduce((best, v, i) => (v > a[best] ? i : best), 0);
const fmt = (v: number, d = 1) => v.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });

export default function FlightCharts({ data }: { data: FlightData }) {
  const { resolvedTheme } = useTheme();
  const c = PALETTE[resolvedTheme === "dark" ? "dark" : "light"];
  const gridRef = useRef<HTMLDivElement>(null);
  const [isCapturing, setIsCapturing] = useState(false);

  const t = data.time;
  const tb = data.burnout_time;
  const burnoutLine = [{ x: tb, label: `Burnout ${tb.toFixed(2)} s` }];
  const fmtS = (x: number) => `${x.toFixed(2)} s`;

  const phaseLegend: LegendItem[] = [
    { label: "Burning", color: c.burn, swatch: true },
    { label: "Coasting", color: c.coast, swatch: true },
  ];
  const axisLegend: LegendItem[] = AXES.map((a) => ({ label: a, color: "currentColor", dash: DASH[a] }));

  /** X/Y/Z × burning/coasting series for a body-frame vector quantity. */
  const vectorSeries = (cols: [number[], number[], number[]]): ChartSeries[] =>
    AXES.flatMap((axis, k) => {
      const { burn, coast } = splitByBurn(t, cols[k], t, tb);
      return [
        { id: `${axis}-burn`, label: `${axis} (burning)`, color: c.burn, dash: DASH[axis], points: burn },
        { id: `${axis}-coast`, label: `${axis} (coasting)`, color: c.coast, dash: DASH[axis], points: coast },
      ];
    });

  const scalarSeries = (xs: number[], ys: number[], name: string, dash?: string): ChartSeries[] => {
    const { burn, coast } = splitByBurn(xs, ys, t, tb);
    return [
      { id: `${name}-burn`, label: `${name} (burning)`, color: c.burn, dash, points: burn },
      { id: `${name}-coast`, label: `${name} (coasting)`, color: c.coast, dash, points: coast },
    ];
  };

  const stats = useMemo(() => {
    const iq = argMax(data.dynamic_pressure);
    const iv = argMax(data.air_speed);
    const accMag = data.acc_body[0].map((ax, i) => Math.hypot(ax, data.acc_body[1][i], data.acc_body[2][i]));
    const ia = argMax(accMag);
    return {
      maxQ: { v: data.dynamic_pressure[iq], t: data.time[iq] },
      maxV: { v: data.air_speed[iv], mach: data.mach[iv], t: data.time[iv] },
      maxA: { v: accMag[ia], t: data.time[ia] },
      ballisticLanding: data.time[data.time.length - 1],
      parachuteLanding: data.parachute_time.length ? data.parachute_time[data.parachute_time.length - 1] : null,
      maxDownrange: Math.max(...data.downrange),
    };
  }, [data]);

  const [apogeeT, apogeeAlt] = data.apogee;

  const angleMask = (ys: number[]) =>
    ys.map((y, i) => (data.air_speed[i] < MIN_AIRSPEED_FOR_ANGLES ? NaN : y));

  const handleSaveAll = async () => {
    if (!gridRef.current || isCapturing) return;
    setIsCapturing(true);
    try {
      await exportNodePng(gridRef.current, "charts_all");
    } finally {
      setIsCapturing(false);
    }
  };

  return (
    <div className="w-full h-full flex flex-col">
      <div className="shrink-0 flex items-start gap-7 px-5 pt-4 pb-3 border-b border-border overflow-x-auto">
        <Stat label="Apogee" value={`${fmt(apogeeAlt)} m`} sub={`at ${fmtS(apogeeT)}`} />
        <Stat label="Max speed" value={`${fmt(stats.maxV.v)} m/s`} sub={`Mach ${stats.maxV.mach.toFixed(2)} at ${fmtS(stats.maxV.t)}`} />
        <Stat label="Max Q" value={`${fmt(stats.maxQ.v, 2)} kPa`} sub={`at ${fmtS(stats.maxQ.t)}`} />
        <Stat label="Max accel" value={`${fmt(stats.maxA.v, 2)} G`} sub={`at ${fmtS(stats.maxA.t)}`} />
        <Stat label="Ballistic landing" value={fmtS(stats.ballisticLanding)} sub={`downrange ${fmt(stats.maxDownrange, 0)} m`} />
        {stats.parachuteLanding != null && (
          <Stat
            label="Parachute landing"
            value={fmtS(stats.parachuteLanding)}
            sub={`descent ${fmtS(stats.parachuteLanding - apogeeT)}`}
          />
        )}
        <Button variant="outline" size="sm" className="ml-auto self-center shrink-0" onClick={handleSaveAll} disabled={isCapturing}>
          {isCapturing ? <Loader2 className="animate-spin" /> : <Images />} Save all (PNG)
        </Button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        <div ref={gridRef} className="grid grid-cols-1 xl:grid-cols-2 gap-3 p-3 bg-card">
          <LineChart
            title="Altitude"
            fileStem="altitude"
            xLabel="Time [s]"
            yLabel="Altitude [m]"
            formatX={fmtS}
            formatY={(v) => `${fmt(v)} m`}
            legend={[...phaseLegend, ...(data.parachute_time.length ? [{ label: "Parachute", color: c.para, swatch: true }] : [])]}
            series={[
              ...scalarSeries(t, data.altitude, "Ballistic"),
              ...(data.parachute_time.length
                ? [
                    {
                      id: "para",
                      label: "Parachute",
                      color: c.para,
                      points: data.parachute_time.map((x, i): Point => [x, data.parachute_altitude[i]]),
                    },
                  ]
                : []),
            ]}
            markers={[{ x: apogeeT, y: apogeeAlt, label: `Apogee ${apogeeAlt.toFixed(0)} m`, color: c.coast }]}
          />

          <LineChart
            title="Altitude vs Downrange"
            fileStem="downrange_altitude"
            xLabel="Downrange [m]"
            yLabel="Altitude [m]"
            formatX={(v) => `${fmt(v)} m`}
            formatY={(v) => `${fmt(v)} m`}
            legend={phaseLegend}
            series={scalarSeries(data.downrange, data.altitude, "Altitude")}
          />

          <LineChart
            title="Body Velocity"
            fileStem="body_velocity"
            xLabel="Time [s]"
            yLabel="Body Velocity [m/s]"
            formatX={fmtS}
            formatY={(v) => `${fmt(v, 2)} m/s`}
            legend={[...phaseLegend, ...axisLegend]}
            series={vectorSeries(data.vel_body)}
            vLines={burnoutLine}
          />

          <LineChart
            title="Body Acceleration"
            fileStem="body_acceleration"
            xLabel="Time [s]"
            yLabel="Body Acceleration [G]"
            formatX={fmtS}
            formatY={(v) => `${fmt(v, 2)} G`}
            legend={[...phaseLegend, ...axisLegend]}
            series={vectorSeries(data.acc_body)}
            vLines={burnoutLine}
          />

          <LineChart
            title="Dynamic Pressure"
            fileStem="dynamic_pressure"
            xLabel="Time [s]"
            yLabel="Dynamic Pressure [kPa]"
            formatX={fmtS}
            formatY={(v) => `${fmt(v, 2)} kPa`}
            legend={phaseLegend}
            series={scalarSeries(t, data.dynamic_pressure, "Q")}
            markers={[{ x: stats.maxQ.t, y: stats.maxQ.v, label: `Max Q ${stats.maxQ.v.toFixed(2)} kPa`, color: c.burn }]}
            vLines={burnoutLine}
          />

          <LineChart
            title="Angle of Attack / Sideslip"
            fileStem="angle_of_attack"
            xLabel="Time [s]"
            yLabel="Angle [deg]"
            formatX={fmtS}
            formatY={(v) => `${fmt(v, 2)}°`}
            legend={[
              ...phaseLegend,
              { label: "AoA α", color: "currentColor" },
              { label: "Sideslip β", color: "currentColor", dash: DASH.Y },
            ]}
            series={[
              ...scalarSeries(t, angleMask(data.aoa), "AoA α"),
              ...scalarSeries(t, angleMask(data.sideslip), "Sideslip β", DASH.Y),
            ]}
            vLines={burnoutLine}
            note={`Samples with airspeed below ${MIN_AIRSPEED_FOR_ANGLES} m/s are omitted (angle undefined).`}
          />

          <LineChart
            title="Mach Number"
            fileStem="mach"
            xLabel="Time [s]"
            yLabel="Mach [-]"
            formatX={fmtS}
            formatY={(v) => v.toFixed(3)}
            legend={phaseLegend}
            series={scalarSeries(t, data.mach, "Mach")}
            vLines={burnoutLine}
          />
        </div>
      </div>
    </div>
  );
}
