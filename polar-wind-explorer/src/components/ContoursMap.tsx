/** Shaded contour map of monthly mean or P95 wind speed from the 2-degree
 * coarse store, colored on the shared speed scale. The field is rendered on a
 * canvas by inverse-projecting each pixel to lon/lat and bilinearly
 * interpolating the grid -- no seams at the dateline or pole, and zooming just
 * changes the pixel->geo mapping. Pixels where the interpolated value crosses
 * a 5 m/s band edge (10 above a 40 m/s scale) are darkened so the bands read
 * as contour lines; the lines continue above the color clamp, keeping
 * structure visible inside the saturated region. */
import { useEffect, useMemo, useRef, useState } from "react";
import { feature } from "topojson-client";
import { T } from "../tokens";
import { speedTier, viridisRGB } from "../viridis";
import { makeView } from "../geo/projection";
import { useMapZoom } from "../geo/useMapZoom";
import type { Climatology } from "../data/climatology";
import type { AppState } from "../state";

const RES = 2; // canvas pixels per viewBox unit

/** Inline value labels on the contour lines: for each iso level, pick up to
 * two boundary pixels far from other labels and the disc/canvas edges, rotate
 * the text along the line's local direction (principal axis of the nearby
 * boundary pixels), and draw it with a white halo so it reads on any band. */
function drawContourLabels(
  ctx: CanvasRenderingContext2D, cand: Map<number, number[]>,
  W: number, H: number, zoom: { k: number; tx: number; ty: number },
  view: { vb: [number, number] }, cx: number, cy: number, discR: number,
) {
  const scx = (cx * zoom.k + zoom.tx) * RES, scy = (cy * zoom.k + zoom.ty) * RES;
  const srr = discR * zoom.k * RES;
  const margin = 10 * RES;
  const placed: { x: number; y: number; iso: number }[] = [];
  ctx.font = `600 ${7.5 * RES}px ${T.mono}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  for (const [iso, pix] of [...cand.entries()].sort((a, b) => a[0] - b[0])) {
    if (pix.length < 40) continue; // too short a line to carry a label
    let done = 0;
    for (let t = 0; t < pix.length && done < 2; t++) {
      const k = pix[(t * 7919) % pix.length]; // deterministic scatter, no raster bias
      const x = k % W, y = (k - x) / W;
      if (x < margin || y < margin || x > W - margin || y > H - margin) continue;
      if (Math.hypot(x - scx, y - scy) > srr - margin) continue;
      if (placed.some((p) => Math.hypot(p.x - x, p.y - y) <
        (p.iso === iso ? 170 : 46) * RES)) continue;
      // local line direction from same-iso boundary pixels around the spot
      let sxx = 0, syy = 0, sxy = 0, n = 0;
      const strd = Math.max(1, Math.floor(pix.length / 500));
      for (let q = 0; q < pix.length; q += strd) {
        const dx = (pix[q] % W) - x, dy = Math.floor(pix[q] / W) - y;
        const d2 = dx * dx + dy * dy;
        if (d2 > 0 && d2 < (14 * RES) ** 2) { sxx += dx * dx; syy += dy * dy; sxy += dx * dy; n++; }
      }
      const ang = n >= 3 ? 0.5 * Math.atan2(2 * sxy, sxx - syy) : 0;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ang);
      ctx.lineWidth = 3 * RES;
      ctx.strokeStyle = "rgba(255,255,255,.9)";
      ctx.strokeText(String(iso), 0, 0);
      ctx.fillStyle = "#1f2730";
      ctx.fillText(String(iso), 0, 0);
      ctx.restore();
      placed.push({ x, y, iso });
      done++;
    }
  }
}

export type ContourStat = "mean" | "p95";

export function ContoursMap(props: {
  state: AppState; clim: Climatology; levelIdx: number; smax: number;
  stat: ContourStat;
  onDomain?: (tier: number) => void;
}) {
  const { state, clim } = props;
  const view = useMemo(() => makeView(state.region), [state.region]);
  const [land, setLand] = useState<GeoJSON.FeatureCollection | null>(null);
  const [field, setField] = useState<Awaited<ReturnType<Climatology["coarseScalar"]>>>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [probe, setProbe] = useState<number | null>(null);
  const { zoom, svgRef, handlers, reset } = useMapZoom(view, state.region);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    fetch("geo/land-50m.json")
      .then((r) => r.json())
      .then((topo) => setLand(feature(topo, topo.objects.land) as never))
      .catch(() => setLand(null));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setStatus("loading");
    clim.coarseScalar(state.region, props.stat === "p95" ? "speed_p95" : "mean_speed",
                      props.levelIdx, state.month)
      .then((f) => {
        if (cancelled) return;
        setField(f); setStatus(f ? "ready" : "error");
        if (f) {
          let vmax = 0;
          for (const v of f.values) if (Number.isFinite(v) && v > vmax) vmax = v;
          props.onDomain?.(speedTier(vmax));
        }
      })
      .catch(() => { if (!cancelled) { setField(null); setStatus("error"); } });
    return () => { cancelled = true; };
  }, [state.region, state.month, props.levelIdx, props.stat, clim]);

  // NaN-tolerant bilinear sampler over the lat/lon grid (lon wraps; lat is
  // rejected past half a cell beyond the data cap instead of clamp-stretched)
  const sample = useMemo(() => {
    if (!field) return null;
    const { lats, lons, values, nlat, nlon } = field;
    const lat0 = lats[0], dlat = lats[1] - lats[0];
    const lon0 = lons[0], dlon = lons[1] - lons[0];
    return (lon: number, lat: number): number => {
      const fi = (lat - lat0) / dlat;
      if (fi < -0.5 || fi > nlat - 0.5) return NaN;
      const fj = ((((lon - lon0) % 360) + 360) % 360) / dlon;
      const i0 = Math.max(0, Math.min(nlat - 2, Math.floor(fi)));
      const ti = Math.max(0, Math.min(1, fi - i0));
      const j0 = Math.floor(fj) % nlon, j1 = (j0 + 1) % nlon;
      const tj = fj - Math.floor(fj);
      let s = 0, w = 0;
      const acc = (i: number, j: number, wt: number) => {
        const v = values[i * nlon + j];
        if (Number.isFinite(v)) { s += v * wt; w += wt; }
      };
      acc(i0, j0, (1 - ti) * (1 - tj)); acc(i0, j1, (1 - ti) * tj);
      acc(i0 + 1, j0, ti * (1 - tj)); acc(i0 + 1, j1, ti * tj);
      return w > 0.25 ? s / w : NaN;
    };
  }, [field]);

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      const cv = canvasRef.current;
      if (!cv) return;
      const W = Math.round(view.vb[0] * RES), H = Math.round(view.vb[1] * RES);
      if (cv.width !== W) cv.width = W;
      if (cv.height !== H) cv.height = H;
      const ctx = cv.getContext("2d")!;
      ctx.clearRect(0, 0, W, H);
      if (!sample) return;
      const img = ctx.createImageData(W, H);
      const px = img.data;
      const band = new Int16Array(W * H).fill(-32768);
      const step = props.smax > 40 ? 10 : 5;
      const inv = view.projection.invert!;
      // the clipAngle disc projects to a circle: r = 2 * scale * tan(clip / 2)
      const cx = view.vb[0] / 2, cy = view.vb[1] / 2;
      const discR = 2 * view.projection.scale() * Math.tan((view.clipDeg * Math.PI) / 360);
      for (let y = 0; y < H; y++) {
        const gy = (y / RES - zoom.ty) / zoom.k;
        for (let x = 0; x < W; x++) {
          const gx = (x / RES - zoom.tx) / zoom.k;
          if (Math.hypot(gx - cx, gy - cy) > discR) continue;
          const ll = inv([gx, gy]);
          if (!ll) continue;
          const v = sample(ll[0], ll[1]);
          if (!Number.isFinite(v)) continue;
          const k = y * W + x;
          band[k] = Math.floor(v / step);
          const [r, g, b] = viridisRGB(v / props.smax);
          px[k * 4] = r; px[k * 4 + 1] = g; px[k * 4 + 2] = b; px[k * 4 + 3] = 255;
        }
      }
      // darken pixels on a band boundary so the edges read as contour lines,
      // remembering each boundary pixel's iso value for label placement
      const cand = new Map<number, number[]>();
      for (let y = 1; y < H; y++) {
        for (let x = 1; x < W; x++) {
          const k = y * W + x, b0 = band[k];
          if (b0 === -32768) continue;
          const l = band[k - 1], u = band[k - W];
          const nb = l !== -32768 && l !== b0 ? l : u !== -32768 && u !== b0 ? u : b0;
          if (nb === b0) continue;
          px[k * 4] = px[k * 4] * 0.45; px[k * 4 + 1] = px[k * 4 + 1] * 0.45;
          px[k * 4 + 2] = px[k * 4 + 2] * 0.45;
          const iso = Math.max(nb, b0) * step;
          let a = cand.get(iso);
          if (!a) { a = []; cand.set(iso, a); }
          if (a.length < 4000) a.push(k);
        }
      }
      ctx.putImageData(img, 0, 0);
      drawContourLabels(ctx, cand, W, H, zoom, view, cx, cy, discR);
    });
    return () => cancelAnimationFrame(id);
  }, [sample, zoom, view, props.smax]);

  // cursor readout: invert the hovered pixel and sample the field
  const onProbe = (e: React.PointerEvent<SVGSVGElement>) => {
    handlers.onPointerMove(e);
    if (!sample) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const gx = (((e.clientX - rect.left) / rect.width) * view.vb[0] - zoom.tx) / zoom.k;
    const gy = (((e.clientY - rect.top) / rect.height) * view.vb[1] - zoom.ty) / zoom.k;
    const ll = view.projection.invert!([gx, gy]);
    const v = ll ? sample(ll[0], ll[1]) : NaN;
    setProbe(Number.isFinite(v) ? v : null);
  };

  return (
    <div style={{ position: "relative" }}>
      <canvas ref={canvasRef} style={{ display: "block", width: "100%",
        aspectRatio: `${view.vb[0]} / ${view.vb[1]}` }} />
      <svg ref={svgRef} viewBox={`0 0 ${view.vb[0]} ${view.vb[1]}`}
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%",
          cursor: zoom.k > 1 ? "grab" : "default", touchAction: "none" }}
        {...handlers} onPointerMove={onProbe}
        onPointerLeave={(e) => { handlers.onPointerLeave(e); setProbe(null); }}>
        {land && (
          <g transform={`translate(${zoom.tx},${zoom.ty}) scale(${zoom.k})`}>
            <path d={view.path(land) ?? undefined} fill="none"
              stroke="rgba(28,34,42,.55)" strokeWidth={1.1 / zoom.k}
              strokeLinejoin="round" />
          </g>
        )}
      </svg>
      <div style={{ position: "absolute", left: 6, bottom: 4, font: `500 9px ${T.mono}`,
        color: T.textMuted2, pointerEvents: "none" }}>
        scroll to zoom · drag to pan
      </div>
      {probe !== null && (
        <div style={{ position: "absolute", right: 6, bottom: 4, padding: "1px 5px",
          borderRadius: 4, background: "rgba(255,255,255,.85)",
          font: `600 9.5px ${T.mono}`, color: T.textBody, pointerEvents: "none" }}>
          {probe.toFixed(1)} m/s
        </div>
      )}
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
          Contour field unavailable{clim.synthetic ? " in synthetic mode" : ""}.
        </div>
      )}
    </div>
  );
}
