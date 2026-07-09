/** Speed-class histogram for the selected station/level/month: five equal
 * bands matching the rose legend classes/colors, marked with the exact P95
 * from the store (computed pipeline-side from the full sample distribution;
 * P5/P50 are NOT shown -- 5 coarse bins cannot place them accurately). */
import { useEffect, useState } from "react";
import { T } from "../tokens";
import { ROSE_COLORS, classLabels } from "../viridis";
import type { Climatology } from "../data/climatology";
import type { AppState } from "../state";
import type { StationDef } from "./WindRoseMap";

const P = { l: 40, t: 20, r: 8, b: 20 }, VW = 520, VH = 150;

export function SpeedHistogram(props: {
  state: AppState; station: StationDef; clim: Climatology; levelIdx: number;
}) {
  const { state, station, clim } = props;
  const [dist, setDist] = useState<{ shares: number[]; n: number; p95: number | null } | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    let cancelled = false;
    setStatus("loading");
    clim.speedDistribution(state.region, station.lat, station.lon,
                           props.levelIdx, state.month)
      .then((d) => { if (!cancelled) { setDist(d); setStatus("ready"); } })
      .catch(() => { if (!cancelled) { setDist(null); setStatus("error"); } });
    return () => { cancelled = true; };
  }, [state.region, station.lat, station.lon, props.levelIdx, state.month, clim]);

  const EDGES = clim.speedClassEdges;      // contract-supplied lower edges
  const bandW = EDGES.length > 1 ? EDGES[1] - EDGES[0] : 5;
  const shares = dist?.shares ?? Array(EDGES.length).fill(0);
  const empty = shares.every((s) => s === 0);
  const p95 = dist?.p95 ?? null;
  const gw = VW - P.l - P.r, gh = VH - P.t - P.b;
  const bw = gw / EDGES.length; // equal-width class bands
  // value-based position inside closed bands; CDF-fraction inside the open
  // last band (drawing it to scale would let one class dominate the plot)
  const cdf: number[] = [0];
  shares.forEach((s, i) => cdf.push(cdf[i] + s));
  const x = (v: number) => {
    if (v <= EDGES[EDGES.length - 1]) return P.l + (v / bandW) * bw;
    const i = EDGES.length - 1;
    const q = shares[i] > 0 ? Math.min(1, (0.95 - cdf[i]) / shares[i]) : 0.5;
    return P.l + (i + q) * bw;
  };
  const ymax = Math.max(0.25, ...shares) * 1.12;
  const y = (s: number) => P.t + gh - (s / ymax) * gh;

  return (
    <div style={{ position: "relative" }}>
      <svg viewBox={`0 0 ${VW} ${VH}`} width="100%" style={{ display: "block" }}>
        {shares.map((s, i) => (
          <rect key={i} x={P.l + i * bw + 1} y={y(s)} width={bw - 2}
            height={P.t + gh - y(s)} fill={ROSE_COLORS[i]}>
            <title>{`${classLabels(EDGES)[i]}: ${(s * 100).toFixed(1)}%`}</title>
          </rect>
        ))}
        <line x1={P.l} y1={P.t + gh} x2={P.l + gw} y2={P.t + gh}
          stroke={T.guideOuter} strokeWidth={0.8} />
        {EDGES.map((v, i) => (
          <text key={v} x={P.l + i * bw} y={VH - 7} textAnchor="middle" fontSize={6.5}
            fill={T.textMuted} fontFamily={T.mono}>{v}</text>
        ))}
        <text x={P.l + gw} y={VH - 7} textAnchor="end" fontSize={6.5}
          fill={T.textMuted} fontFamily={T.mono}>{`${EDGES[EDGES.length - 1]}+ m/s`}</text>
        <text x={P.l - 5} y={y(ymax / 1.12) + 3} textAnchor="end" fontSize={6.5}
          fill={T.textMuted} fontFamily={T.mono}>
          {`${Math.round((ymax / 1.12) * 100)}%`}
        </text>
        {!empty && p95 !== null && (
          <g>
            <line x1={x(p95)} y1={P.t + 2} x2={x(p95)} y2={P.t + gh}
              stroke={T.textPrimary} strokeWidth={0.9} strokeDasharray="2.5,2" />
            <text x={Math.min(x(p95), VW - P.r - 2)} y={P.t - 3}
              textAnchor={x(p95) > VW - 60 ? "end" : "middle"} fontSize={7}
              fontWeight={700} fill={T.textPrimary} fontFamily={T.mono}>
              {`P95 ${p95.toFixed(1)} m/s`}
            </text>
          </g>
        )}
      </svg>
      {status === "loading" && (
        <div style={{ position: "absolute", inset: 0, background: "rgba(255,255,255,.55)",
          display: "flex", alignItems: "center", justifyContent: "center",
          font: `500 11px ${T.mono}`, color: T.textBody2 }}>Loading distribution…</div>
      )}
      {(status === "error" || (status === "ready" && empty)) && (
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center",
          justifyContent: "center", font: `500 11px ${T.mono}`, color: T.textBody2 }}>
          {status === "error" ? "Couldn't load the distribution."
            : "No samples for this month."}
        </div>
      )}
    </div>
  );
}
