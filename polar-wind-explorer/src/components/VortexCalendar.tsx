/** Vortex-transition calendar: one row per window year, a dot per detected
 * event (spring final reversal / fall onset). 10 hPa is the primary series
 * (large dots, drives the median line + range band); 70 hPa events render as
 * small muted dots where defined. The Antarctic axis starts in July so its
 * year-boundary-spanning window reads left to right. */
import { useEffect, useState } from "react";
import { T } from "../tokens";
import type { Climatology, VortexTransition } from "../data/climatology";
import type { AppState } from "../state";

const P = { l: 32, t: 16, r: 8, b: 16 }, VW = 344, RH = 13;
const SPRING = "#c96a1b", FALL = "#2c728e"; // shape-redundant: circle vs diamond
const MONL = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];

function dayOffset(iso: string, windowYear: number, startMonth: number): number {
  const d = new Date(iso + "T00:00:00Z");
  const epoch = Date.UTC(windowYear, startMonth, 1);
  return (d.getTime() - epoch) / 86400000;
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2]
    : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

export function VortexCalendar(props: { state: AppState; clim: Climatology }) {
  const { state, clim } = props;
  const [rows, setRows] = useState<VortexTransition[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    let cancelled = false;
    setStatus("loading");
    clim.vortexTransitions(state.region)
      .then((r) => { if (!cancelled) { setRows(r); setStatus("ready"); } })
      .catch(() => { if (!cancelled) setStatus("error"); });
    return () => { cancelled = true; };
  }, [state.region, clim]);

  const startMonth = state.region === "greenland" ? 0 : 6; // Jan vs Jul axis
  const [y0, y1] = state.yearRange;
  const years = [...new Set(rows.map((r) => r.window_year))]
    .filter((y) => y >= y0 && y <= y1).sort();
  const inRange = rows.filter((r) => r.window_year >= y0 && r.window_year <= y1);

  const gw = VW - P.l - P.r, days = 366;
  const x = (d: number) => P.l + (Math.min(days, Math.max(0, d)) / days) * gw;
  const yRow = (yi: number) => P.t + yi * RH + RH / 2;
  const VH = P.t + years.length * RH + P.b;

  type Ev = { day: number; year: number; level: number; kind: "spring" | "fall"; iso: string };
  const events: Ev[] = [];
  for (const r of inRange) {
    if (r.level_hpa === 100) continue; // legend encodes only 10 (large) / 70 (small)
    for (const [kind, iso] of [["spring", r.spring_final], ["fall", r.fall_onset]] as const) {
      if (!iso) continue;
      events.push({ day: dayOffset(iso, r.window_year, startMonth),
        year: r.window_year, level: r.level_hpa, kind, iso });
    }
  }
  const primary = (kind: string) =>
    events.filter((e) => e.kind === kind && e.level === 10).map((e) => e.day);
  const bands = (["spring", "fall"] as const).map((kind) => {
    const ds = primary(kind);
    return { kind, min: Math.min(...ds), max: Math.max(...ds), med: median(ds) };
  }).filter((b) => Number.isFinite(b.min) && b.med !== null);

  const fmt = (d: number) => {
    const t = new Date(Date.UTC(2019, startMonth, 1) + d * 86400000);
    return t.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  };

  return (
    <div style={{ position: "relative" }}>
      <svg viewBox={`0 0 ${VW} ${VH}`} width="100%" style={{ display: "block" }}>
        {bands.map((b) => (
          <g key={b.kind}>
            <rect x={x(b.min)} y={P.t - 2} width={Math.max(1, x(b.max) - x(b.min))}
              height={years.length * RH + 4}
              fill={b.kind === "spring" ? SPRING : FALL} opacity={0.09} />
            <line x1={x(b.med!)} y1={P.t - 2} x2={x(b.med!)}
              y2={P.t + years.length * RH + 2}
              stroke={b.kind === "spring" ? SPRING : FALL}
              strokeWidth={0.9} strokeDasharray="3,2.5">
              <title>{`median ${b.kind === "spring" ? "spring reversal" : "fall onset"} (10 hPa): ${fmt(b.med!)}`}</title>
            </line>
          </g>
        ))}
        {Array.from({ length: 12 }, (_, i) => {
          const d = (i * days) / 12;
          return (
            <g key={i}>
              <line x1={x(d)} y1={P.t} x2={x(d)} y2={P.t + years.length * RH}
                stroke={T.guideInner} strokeWidth={0.4} />
              <text x={x(d + days / 24)} y={VH - 5} textAnchor="middle" fontSize={6.5}
                fill={T.textMuted} fontFamily={T.mono}>
                {MONL[(startMonth + i) % 12]}
              </text>
            </g>
          );
        })}
        {years.map((yr, yi) => (
          <text key={yr} x={P.l - 4} y={yRow(yi) + 2.3} textAnchor="end" fontSize={6.5}
            fill={T.textBody} fontFamily={T.mono}>{yr}</text>
        ))}
        {events.map((e, i) => {
          const yi = years.indexOf(e.year);
          if (yi < 0) return null;
          const big = e.level === 10, r = big ? 3 : 1.9;
          const cx = x(e.day), cy = yRow(yi);
          const col = e.kind === "spring" ? SPRING : FALL;
          const label = `${e.year} ${e.kind === "spring" ? "spring reversal" : "fall onset"} (${e.level} hPa): ${e.iso}`;
          return e.kind === "spring" ? (
            <circle key={i} cx={cx} cy={cy} r={r} fill={col}
              opacity={big ? 0.95 : 0.55}><title>{label}</title></circle>
          ) : (
            <path key={i} fill={col} opacity={big ? 0.95 : 0.55}
              d={`M${cx},${cy - r * 1.25} L${cx + r * 1.25},${cy} L${cx},${cy + r * 1.25} L${cx - r * 1.25},${cy} Z`}>
              <title>{label}</title>
            </path>
          );
        })}
      </svg>
      {status === "ready" && events.length === 0 && (
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center",
          justifyContent: "center", font: `500 10.5px ${T.mono}`, color: T.textBody2 }}>
          No transitions in the selected years.
        </div>
      )}
      {status === "error" && (
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center",
          justifyContent: "center", font: `500 10.5px ${T.mono}`, color: T.textBody2 }}>
          Transition data unavailable.
        </div>
      )}
      <div style={{ display: "flex", gap: 12, font: `10px ${T.mono}`, color: T.textBody2,
        marginTop: 2, flexWrap: "wrap" }}>
        <span><span style={{ color: SPRING }}>●</span> spring final reversal</span>
        <span><span style={{ color: FALL }}>◆</span> fall onset</span>
        <span style={{ color: T.textMuted2 }}>large = 10 hPa · small = 70 hPa · band = range · dash = median</span>
      </div>
    </div>
  );
}
