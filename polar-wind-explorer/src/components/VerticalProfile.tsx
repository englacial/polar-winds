/** Altitude x month heatmap -- geometry from the design reference (VW=520,
 * margins {l:44,t:8,r:8,b:18}, ch=16, viridis fill, white flow arrows,
 * accent outlines on the selected month column and altitude row). */
import { useEffect, useMemo, useState } from "react";
import { T } from "../tokens";
import { speedTier, viridis } from "../viridis";
import { makeView, safeLat, vectorToScreen } from "../geo/projection";
import { NORTH_COLOR } from "./RoseGlyph";
import { LEVELS_KM } from "../data/climatology";
import type { Climatology } from "../data/climatology";
import type { AppState } from "../state";
import type { StationDef } from "./WindRoseMap";

const MONL = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];
const P = { l: 44, t: 8, r: 8, b: 18 }, VW = 520, CH = 16;

const levelLabel = (km: number) =>
  km >= 1 ? (Number.isInteger(km) ? `${km}${km === 20 || km === 2 ? " km" : ""}` : `${km}`)
          : km >= 0.1 ? `${km * 1000} m` : `${Math.round(km * 1000)} m`;

export function VerticalProfile(props: {
  state: AppState; station: StationDef; clim: Climatology; levelIdx: number;
  smax: number; showArrows?: boolean; onDomain?: (tier: number) => void;
  /** month index the x-axis starts at (0 = January, 6 = July) */
  startMonth?: number;
}) {
  const startMonth = props.startMonth ?? 0;
  const { state, station, clim } = props;
  const [grid, setGrid] = useState<{ u: number; v: number; speed: number }[][] | null>(null);
  const [below, setBelow] = useState<boolean[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const view = useMemo(() => makeView(state.region), [state.region]);
  // screen direction of true north at this station (map-projection frame)
  const northAngle = useMemo(() => {
    const [nx, ny] = vectorToScreen(view.projection, station.lon, safeLat(station.lat), 0, 1);
    return Math.atan2(ny, nx);
  }, [view, station.lon, station.lat]);

  useEffect(() => {
    let cancelled = false;
    setStatus("loading");
    clim.profile(state.region, station.lat, station.lon, state.yearRange)
      .then((g) => {
        if (cancelled) return;
        setGrid(g); setStatus("ready");
        const vmax = Math.max(0, ...g.flat().map((w) => w.speed)
          .filter(Number.isFinite));
        props.onDomain?.(speedTier(vmax));
      })
      // clear any previous grid: a stale (possibly synthetic, from the
      // manifest-loading phase) render must not sit under the error message
      .catch(() => { if (!cancelled) { setGrid(null); setStatus("error"); } });
    clim.belowSurface(state.region, station.lat, station.lon)
      .then((b) => { if (!cancelled) setBelow(b); })
      .catch(() => { if (!cancelled) setBelow([]); });
    return () => { cancelled = true; };
  }, [state.region, station.lat, station.lon, state.yearRange, clim]);

  const nLev = LEVELS_KM.length;                       // rows: top = highest level
  const rows = [...Array(nLev).keys()].reverse();      // level idx high->low
  const gw = VW - P.l - P.r, cw = gw / 12, VH = P.t + nLev * CH + P.b;
  const showArrows = props.showArrows !== false;

  return (
    <div style={{ position: "relative" }}>
      <svg viewBox={`0 0 ${VW} ${VH}`} width="100%" style={{ display: "block" }}>
        <defs>
          <pattern id="belowSurfaceHatch" width="5" height="5"
            patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="5" height="5" fill="#dde1e5" />
            <line x1="0" y1="0" x2="0" y2="5" stroke="#b9bfc6" strokeWidth="1.4" />
          </pattern>
        </defs>
        {rows.map((lev, ri) => (
          <g key={lev}>
            <text x={P.l - 6} y={P.t + CH * ri + CH / 2 + 2.4} textAnchor="end"
              fontSize={7} fill={T.textBody} fontFamily={T.mono}>
              {levelLabel(LEVELS_KM[lev])}
            </text>
            {Array.from({ length: 12 }, (_, mi) => {
              const am = (startMonth + mi) % 12; // actual month at this column
              const w0 = grid?.[lev]?.[am];
              // real stores carry NaN for months outside the seasonal window
              const isBelow = below[lev] === true;
              const w = !isBelow && w0 && Number.isFinite(w0.speed) ? w0 : undefined;
              const x = P.l + cw * mi, y = P.t + CH * ri;
              const ccx = x + cw / 2, ccy = y + CH / 2;
              const fill = isBelow ? "url(#belowSurfaceHatch)"
                : w ? viridis(w.speed / props.smax) : "#f2f4f6";
              let arrow: JSX.Element | null = null;
              if (w && showArrows) {
                // map-projection frame, same as the rose glyphs; the red
                // rosette below the grid shows where true north points
                const [sx, sy] = vectorToScreen(view.projection, station.lon, safeLat(station.lat), w.u, w.v);
                const ang = Math.atan2(sy, sx), L = Math.min(cw, CH) * 0.3;
                const ex = ccx + Math.cos(ang) * L, ey = ccy + Math.sin(ang) * L;
                arrow = (
                  <g opacity={0.92}>
                    <line x1={ccx - Math.cos(ang) * L} y1={ccy - Math.sin(ang) * L}
                      x2={ex} y2={ey} stroke="#fff" strokeWidth={0.9} strokeLinecap="round" />
                    <path d={`M${ex},${ey} L${ex - 2.1 * Math.cos(ang - 0.5)},${ey - 2.1 * Math.sin(ang - 0.5)} L${ex - 2.1 * Math.cos(ang + 0.5)},${ey - 2.1 * Math.sin(ang + 0.5)} Z`} fill="#fff" />
                  </g>
                );
              }
              return (
                <g key={mi}>
                  <rect x={x} y={y} width={cw + 0.4} height={CH + 0.4} fill={fill}>
                    {isBelow && <title>level is below the terrain surface here</title>}
                  </rect>
                  {arrow}
                </g>
              );
            })}
          </g>
        ))}
        <rect x={P.l + cw * ((state.month - startMonth + 12) % 12)} y={P.t}
          width={cw} height={nLev * CH}
          fill="none" stroke={T.accent} strokeWidth={1.4} />
        <rect x={P.l} y={P.t + CH * rows.indexOf(props.levelIdx)} width={gw} height={CH}
          fill="none" stroke={T.accent} strokeWidth={1.4} />
        {Array.from({ length: 12 }, (_, mi) => {
          const am = (startMonth + mi) % 12;
          return (
            <text key={mi} x={P.l + cw * mi + cw / 2} y={VH - 6} textAnchor="middle"
              fontSize={6.5} fill={am === state.month ? T.accent : T.textMuted}
              fontWeight={am === state.month ? 700 : 400} fontFamily={T.mono}>
              {MONL[am]}
            </text>
          );
        })}
      </svg>
      <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center",
        gap: 5, marginTop: 3, font: `10px ${T.mono}`, color: T.textMuted2 }}>
        <svg width={22} height={22} viewBox="0 0 26 26" style={{ display: "block" }}>
          <circle cx={13} cy={13} r={8} fill="none" stroke={T.guideOuter} strokeWidth={0.8} />
          <line x1={13} y1={13}
            x2={13 + 8 * Math.cos(northAngle)} y2={13 + 8 * Math.sin(northAngle)}
            stroke={NORTH_COLOR} strokeWidth={1.1} />
          <text x={13 + 11.5 * Math.cos(northAngle)} y={13 + 11.5 * Math.sin(northAngle) + 2}
            textAnchor="middle" fontSize={6.5} fill={NORTH_COLOR} fontFamily={T.mono}>N</text>
        </svg>
        <span>true north at {station.name}</span>
      </div>
      {status === "loading" && (
        <div style={{ position: "absolute", inset: 0, background: "rgba(255,255,255,.55)",
          display: "flex", alignItems: "center", justifyContent: "center",
          font: `500 11px ${T.mono}`, color: T.textBody2 }}>Loading profile…</div>
      )}
      {status === "error" && (
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center",
          justifyContent: "center", font: `500 11px ${T.mono}`, color: T.textBody2 }}>
          Couldn't load this profile. Pick another station or retry.</div>
      )}
    </div>
  );
}
