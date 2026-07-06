import { useEffect, useMemo, useState } from "react";
import { feature } from "topojson-client";
import { T } from "../tokens";
import { makeView, safeLat, vectorToScreen } from "../geo/projection";
import { useMapZoom } from "../geo/useMapZoom";
import { RoseGlyph } from "./RoseGlyph";
import type { Climatology, CellWind } from "../data/climatology";
import type { AppState, CustomPin, Region } from "../state";

export interface StationDef { name: string; lat: number; lon: number; isCustom: boolean }

export function WindRoseMap(props: {
  state: AppState;
  stations: StationDef[];
  clim: Climatology;
  levelIdx: number;
  onSelect: (i: number) => void;
  onDropPin: (pin: CustomPin) => void;
}) {
  const { state, stations, clim } = props;
  const view = useMemo(() => makeView(state.region), [state.region]);
  const [land, setLand] = useState<GeoJSON.FeatureCollection | null>(null);
  const [winds, setWinds] = useState<(CellWind | null)[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const { zoom, svgRef, moved, handlers, reset } = useMapZoom(view, state.region);

  useEffect(() => {
    fetch("geo/land-50m.json")
      .then((r) => r.json())
      .then((topo) => setLand(feature(topo, topo.objects.land) as never))
      .catch(() => setLand(null)); // map still renders roses without coastline
  }, []);

  useEffect(() => {
    let cancelled = false;
    setStatus("loading");
    Promise.all(
      stations.map((s) =>
        clim.cell(state.region, s.lat, s.lon, props.levelIdx, state.month, state.yearRange)
          .catch(() => null)),
    ).then((w) => {
      if (cancelled) return;
      setWinds(w);
      setStatus(w.every((x) => x === null) ? "error" : "ready");
    });
    return () => { cancelled = true; };
  }, [state.region, state.month, props.levelIdx, state.yearRange, stations, clim]);

  const onMapClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (moved.current) return; // drag, not a click
    // clicks on a rose glyph select the station (glyph handles it); never drop a pin
    if ((e.target as Element).closest?.("[data-glyph]")) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = ((e.clientX - rect.left) / rect.width) * view.vb[0];
    const sy = ((e.clientY - rect.top) / rect.height) * view.vb[1];
    const ll = view.projection.invert?.([(sx - zoom.tx) / zoom.k, (sy - zoom.ty) / zoom.k]);
    if (!ll) return;
    const n = stations.filter((s) => s.isCustom).length + 1;
    props.onDropPin({ lon: ll[0], lat: ll[1], name: `Custom ${n}` });
  };

  const pad = 30; // cull roses fully outside the viewport when zoomed
  return (
    <div style={{ position: "relative" }}>
      <svg ref={svgRef} viewBox={`0 0 ${view.vb[0]} ${view.vb[1]}`} width="100%"
        style={{ display: "block", cursor: zoom.k > 1 ? "grab" : "crosshair", touchAction: "none" }}
        onClick={onMapClick} {...handlers}>
        {land && (
          <g transform={`translate(${zoom.tx},${zoom.ty}) scale(${zoom.k})`}>
            <path d={view.path(land) ?? undefined} fill={T.landFill}
              stroke={T.coastline} strokeWidth={1.2 / zoom.k} strokeLinejoin="round" />
          </g>
        )}
        {stations.map((s, i) => {
          const p = view.projection([s.lon, safeLat(s.lat)]);
          if (!p) return null;
          const px = p[0] * zoom.k + zoom.tx, py = p[1] * zoom.k + zoom.ty;
          if (px < -pad || px > view.vb[0] + pad || py < -pad || py > view.vb[1] + pad) return null;
          const w = winds[i];
          // local screen direction of true north (zoom translates/scales only,
          // never rotates, so this angle is zoom-invariant)
          const [nx, ny] = vectorToScreen(view.projection, s.lon, safeLat(s.lat), 0, 1);
          return (
            <RoseGlyph key={s.name + i} cx={px} cy={py} name={s.name}
              freqs={w?.rose?.freqs ?? new Array(clim.sectors).fill(0)}
              classFractions={w?.rose?.classFractions ??
                new Array(clim.sectors).fill(new Array(clim.speedClasses).fill(0))}
              selected={i === state.station} isCustom={s.isCustom}
              labelAbove={i === 0}
              northAngle={Math.atan2(ny, nx)}
              onSelect={() => props.onSelect(i)} />
          );
        })}
        {/* corner N-arrow removed: each rose carries its own red true-north line */}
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
      {status === "loading" && <Overlay text="Loading winds…" />}
      {status === "error" && <Overlay text="Couldn't load wind data. Check the manifest URL and retry." />}
    </div>
  );
}

function Overlay({ text }: { text: string }) {
  return (
    <div style={{
      position: "absolute", inset: 0, display: "flex", alignItems: "center",
      justifyContent: "center", background: "rgba(255,255,255,.55)",
      font: `500 11px ${T.mono}`, color: T.textBody2, textAlign: "center", padding: 12,
      pointerEvents: "none",
    }}>{text}</div>
  );
}
