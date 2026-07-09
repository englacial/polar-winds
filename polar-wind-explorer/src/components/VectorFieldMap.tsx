/** Whole-cap monthly-mean vector field from the 2-degree coarse store.
 * Arrows are drawn in map-projection frame via vectorToScreen (same convention
 * as the rest of the app), colored by mean speed on the shared 0-30 m/s scale.
 * Only points inside the projection's visible disc are drawn (the store spans
 * the full 60-90 degree cap; Greenland's view is a 14-degree disc), and arrows
 * are thinned in zoomed screen space so density adapts as you zoom in. */
import { useEffect, useMemo, useState } from "react";
import { feature } from "topojson-client";
import { T } from "../tokens";
import { speedTier, viridis } from "../viridis";
import { angularDistanceDeg, makeView, vectorToScreen } from "../geo/projection";
import { useMapZoom } from "../geo/useMapZoom";
import type { Climatology } from "../data/climatology";
import type { AppState } from "../state";

const MIN_PX = 11; // minimum screen spacing between arrow anchors

export function VectorFieldMap(props: {
  state: AppState; clim: Climatology; levelIdx: number; smax: number;
  onDomain?: (tier: number) => void;
}) {
  const { state, clim } = props;
  const view = useMemo(() => makeView(state.region), [state.region]);
  const [land, setLand] = useState<GeoJSON.FeatureCollection | null>(null);
  const [field, setField] = useState<Awaited<ReturnType<Climatology["coarseField"]>>>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const { zoom, svgRef, handlers, reset } = useMapZoom(view, state.region);

  useEffect(() => {
    fetch("geo/land-50m.json")
      .then((r) => r.json())
      .then((topo) => setLand(feature(topo, topo.objects.land) as never))
      .catch(() => setLand(null));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setStatus("loading");
    clim.coarseField(state.region, props.levelIdx, state.month)
      .then((f) => {
        if (cancelled) return;
        setField(f); setStatus(f ? "ready" : "error");
        if (f) {
          let vmax = 0;
          for (const s of f.speed) if (Number.isFinite(s) && s > vmax) vmax = s;
          props.onDomain?.(speedTier(vmax));
        }
      })
      .catch(() => { if (!cancelled) { setField(null); setStatus("error"); } });
    return () => { cancelled = true; };
  }, [state.region, state.month, props.levelIdx, clim]);

  const arrows = useMemo(() => {
    if (!field) return [];
    const out: { x: number; y: number; ang: number; speed: number }[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < field.nlat; i++) {
      for (let j = 0; j < field.nlon; j++) {
        const k = i * field.nlon + j;
        const speed = field.speed[k];
        if (!Number.isFinite(speed)) continue;
        const lat = field.lats[i], lon = field.lons[j];
        // the coarse store spans the whole polar cap; keep only the visible disc
        if (angularDistanceDeg([lon, lat], view.center) > view.clipDeg - 0.5) continue;
        const p = view.projection([lon, lat]);
        if (!p) continue;
        const x = p[0] * zoom.k + zoom.tx, y = p[1] * zoom.k + zoom.ty;
        if (x < 4 || y < 4 || x > view.vb[0] - 4 || y > view.vb[1] - 4) continue;
        // thinning in zoomed screen space: density adapts to the zoom level
        const bucket = `${Math.round(x / MIN_PX)}:${Math.round(y / MIN_PX)}`;
        if (seen.has(bucket)) continue;
        seen.add(bucket);
        const [sx, sy] = vectorToScreen(view.projection, lon, lat,
                                        field.u[k], field.v[k]);
        out.push({ x, y, ang: Math.atan2(sy, sx), speed });
      }
    }
    return out;
  }, [field, view, zoom]);

  return (
    <div style={{ position: "relative" }}>
      <svg ref={svgRef} viewBox={`0 0 ${view.vb[0]} ${view.vb[1]}`} width="100%"
        style={{ display: "block", cursor: zoom.k > 1 ? "grab" : "default", touchAction: "none" }}
        {...handlers}>
        {land && (
          <g transform={`translate(${zoom.tx},${zoom.ty}) scale(${zoom.k})`}>
            <path d={view.path(land) ?? undefined} fill={T.landFill}
              stroke={T.coastline} strokeWidth={1.2 / zoom.k} strokeLinejoin="round" />
          </g>
        )}
        {arrows.map((a, i) => {
          const L = 3.2 + 2.4 * Math.min(1, a.speed / props.smax);
          const ex = a.x + Math.cos(a.ang) * L, ey = a.y + Math.sin(a.ang) * L;
          const col = viridis(a.speed / props.smax);
          return (
            <g key={i}>
              <line x1={a.x - Math.cos(a.ang) * L} y1={a.y - Math.sin(a.ang) * L}
                x2={ex} y2={ey} stroke={col} strokeWidth={1.1} strokeLinecap="round" />
              <path d={`M${ex},${ey} L${ex - 2.2 * Math.cos(a.ang - 0.5)},${ey - 2.2 * Math.sin(a.ang - 0.5)} L${ex - 2.2 * Math.cos(a.ang + 0.5)},${ey - 2.2 * Math.sin(a.ang + 0.5)} Z`}
                fill={col} />
              <title>{`${a.speed.toFixed(1)} m/s`}</title>
            </g>
          );
        })}
      </svg>
      <div style={{ position: "absolute", left: 6, bottom: 4, font: `500 9px ${T.mono}`,
        color: T.textMuted2, pointerEvents: "none" }}>
        scroll to zoom · drag to pan
      </div>
      {zoom.k > 1.01 && (
        <button
          style={{ position: "absolute", right: 6, top: 6, padding: "2px 7px",
            borderRadius: 5, border: `1px solid ${T.guideOuter}`, background: "#fff",
            color: T.textBody2, font: `600 9.5px ${T.mono}`, cursor: "pointer" }}
          onClick={reset}>
          reset {zoom.k.toFixed(1)}×
        </button>
      )}
      {status === "loading" && (
        <div style={{ position: "absolute", inset: 0, background: "rgba(255,255,255,.55)",
          display: "flex", alignItems: "center", justifyContent: "center",
          font: `500 11px ${T.mono}`, color: T.textBody2 }}>Loading field…</div>
      )}
      {status === "error" && (
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center",
          justifyContent: "center", textAlign: "center",
          font: `500 11px ${T.mono}`, color: T.textBody2 }}>
          Vector field unavailable{clim.synthetic ? " in synthetic mode" : ""}.
        </div>
      )}
    </div>
  );
}
