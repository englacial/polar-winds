"""Generate a standalone Antarctica wind widget for embedding in a blog post.

Bakes the 2-degree coarse mean-speed field for one altitude into a single
self-contained HTML file -- no Zarr, no network, no libraries. The page holds
two independently positionable elements:

  <div id="pw-map">     shaded contour map of monthly mean speed (canvas)
  <div id="pw-months">  line plot of the -70S-mean speed + month slider
                        (July-start), which drives the map

Usage (from polar-strato-cache, needs the pipeline venv for xarray/gcsfs):
  .venv/bin/python tools/make_blog_widget.py --level-km 16.2 --out widget.html
"""
from __future__ import annotations
import argparse
import json
import math
from pathlib import Path

import numpy as np
import xarray as xr

STORE = "gs://ice-infrastructure-era5-polar/era5-polar/v1/viz/antarctic_monthly_coarse.zarr"
COAST = Path(__file__).resolve().parents[2] / "polar-wind-explorer/public/geo/land-50m.json"

# mirrors src/data/climatology.ts (nominal geopotential heights per level)
LEVELS_HPA = [1000, 925, 850, 700, 500, 400, 300, 250, 225, 200, 175, 150, 125, 100, 70, 50]
LEVELS_KM = [0.1, 0.75, 1.5, 3, 5.5, 7, 9, 10.4, 11.1, 11.8, 12.7, 13.6, 14.7, 16.2, 18.4, 20.5]

# fixed south-polar stereographic view: 260x260 units, disc clipped at -60S
V = 260.0
R60 = 122.0  # disc radius in view units (leaves a small margin)
SCALE = R60 / (2 * math.tan(math.radians(15)))


def project(lon: float, lat: float) -> tuple[float, float]:
    rho = 2 * SCALE * math.tan(math.radians(90 + lat) / 2)
    return (V / 2 + rho * math.sin(math.radians(lon)),
            V / 2 - rho * math.cos(math.radians(lon)))


def coast_polylines(max_pts: int = 1400) -> list[list[float]]:
    """Antarctic coastline from the explorer's topojson, projected to view
    units and subsampled; returns flat [x0,y0,x1,y1,...] polylines."""
    topo = json.loads(COAST.read_text())
    sx, sy = topo["transform"]["scale"]
    tx, ty = topo["transform"]["translate"]
    arcs = []
    for arc in topo["arcs"]:
        x = y = 0
        pts = []
        for dx, dy in arc:
            x += dx; y += dy
            pts.append((tx + sx * x, ty + sy * y))
        arcs.append(pts)

    def ring(idxs):
        out = []
        for ai in idxs:
            pts = arcs[ai] if ai >= 0 else arcs[~ai][::-1]
            out.extend(pts if not out else pts[1:])
        return out

    rings = []
    geoms = topo["objects"]["land"]
    geoms = geoms["geometries"] if geoms["type"] == "GeometryCollection" else [geoms]
    for g in geoms:
        polys = g["arcs"] if g["type"] == "MultiPolygon" else [g["arcs"]]
        for poly in polys:
            for r in poly:
                pts = ring(r)
                if pts and all(la <= -59.0 for _, la in pts):
                    rings.append(pts)

    total = sum(len(r) for r in rings)
    stride = max(1, total // max_pts)
    out = []
    for r in rings:
        keep = r[::stride]
        if len(keep) < 3:
            continue
        if keep[-1] != r[-1]:
            keep.append(r[-1])  # close the ring
        flat = []
        for lon, la in keep:
            x, y = project(lon, la)
            flat += [round(x, 1), round(y, 1)]
        out.append(flat)
    return out


def speed_tier(vmax: float) -> int:
    return 30 if vmax <= 30 else 45 if vmax <= 45 else 60 if vmax <= 60 else 90


def build_payload(level_km: float, lon_avg: int, smax: int | None) -> dict:
    idx = min(range(len(LEVELS_KM)), key=lambda i: abs(LEVELS_KM[i] - level_km))
    hpa = LEVELS_HPA[idx]
    ds = xr.open_zarr(STORE, consolidated=True)
    da = ds["mean_speed"].sel(level=hpa)
    arr = da.transpose("month", "latitude", "longitude").values.astype("f8")
    lats = ds["latitude"].values.astype("f8")
    lons = ds["longitude"].values.astype("f8")
    assert arr.shape[0] == 12
    assert np.allclose(np.diff(lons), lons[1] - lons[0])

    # -70S series: mean over every 2-degree cell whose row overlaps -70
    rows = [i for i, la in enumerate(lats) if abs(la + 70.0) <= 1.0]
    assert rows, "no grid row overlaps -70S"
    line70 = np.nanmean(arr[:, rows, :], axis=(1, 2))

    # downsample longitude by block mean (display is small; 2 deg is overkill)
    nlon = arr.shape[2] - (arr.shape[2] % lon_avg)
    arr = arr[:, :, :nlon].reshape(12, len(lats), nlon // lon_avg, lon_avg).mean(3)
    lons = lons[:nlon].reshape(-1, lon_avg).mean(1)

    smax = smax or speed_tier(float(np.nanmax(arr)))
    field = np.where(np.isfinite(arr), np.round(arr * 10), -1).astype(int)
    return {
        "levelKm": LEVELS_KM[idx], "levelHpa": hpa,
        "smax": smax, "step": 10 if smax > 40 else 5,
        "V": V, "S": round(SCALE, 3), "R60": R60,
        "grid": {"lat0": float(lats[0]), "dlat": float(lats[1] - lats[0]),
                 "lon0": float(lons[0]), "dlon": float(lons[1] - lons[0]),
                 "nlat": int(len(lats)), "nlon": int(len(lons))},
        "field": field.ravel().tolist(),          # month-major, values x10, -1 = no data
        "line70": [round(float(v), 2) for v in line70],  # calendar order Jan..Dec
        "note": "ERA5 monthly climatology 2016–2025",
    }


TEMPLATE = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Antarctic winds at __KM__ km</title>
<!--
  Standalone widget: copy the two <div>s below anywhere in your post (they can
  be positioned independently) and include the <script> once. All data is
  embedded; nothing is fetched. Size is controlled by the .pw-box max-width.
-->
<style>
  .pw-box { max-width: 340px; font-family: 'IBM Plex Mono', ui-monospace, Menlo, Consolas, monospace; }
  #pw-map canvas { display: block; width: 100%; height: auto; }
  #pw-months input[type=range] { -webkit-appearance: none; appearance: none; display: block;
    width: 100%; height: 18px; margin: 2px 0 0; padding: 0; background: transparent; }
  #pw-months input[type=range]::-webkit-slider-runnable-track { height: 4px;
    background: #d7dce2; border-radius: 2px; }
  #pw-months input[type=range]::-webkit-slider-thumb { -webkit-appearance: none;
    width: 14px; height: 14px; border-radius: 50%; background: #00aae6;
    border: none; margin-top: -5px; cursor: pointer; }
  #pw-months input[type=range]::-moz-range-track { height: 4px; background: #d7dce2;
    border-radius: 2px; }
  #pw-months input[type=range]::-moz-range-thumb { width: 14px; height: 14px;
    border-radius: 50%; background: #00aae6; border: none; cursor: pointer; }
</style>
</head>
<body>

<div id="pw-map" class="pw-box"></div>
<div id="pw-months" class="pw-box" style="margin-top:14px"></div>

<script>
(function () {
"use strict";
var D = __PAYLOAD__;
var RES = 2, W = Math.round(D.V * RES), H = W;
var MONTHS = ["January","February","March","April","May","June","July",
              "August","September","October","November","December"];
var DISP = []; for (var i = 0; i < 12; i++) DISP.push((6 + i) % 12); // July start
var month = 6; // calendar index of the selected month (start at July)

/* ---- viridis (same stops as the explorer) ---- */
var STOPS = ["#440154","#472d7b","#3b528b","#2c728e","#21908c","#27ad81","#5cc863","#aadc32","#fde725"]
  .map(function (c) { return [1,3,5].map(function (i) { return parseInt(c.slice(i, i + 2), 16); }); });
function viridis(t) {
  t = isFinite(t) ? Math.max(0, Math.min(1, t)) : 0;
  var x = t * (STOPS.length - 1), i = Math.floor(x), f = x - i;
  var a = STOPS[i], b = STOPS[Math.min(i + 1, STOPS.length - 1)];
  return [Math.round(a[0]+(b[0]-a[0])*f), Math.round(a[1]+(b[1]-a[1])*f), Math.round(a[2]+(b[2]-a[2])*f)];
}

/* ---- NaN-tolerant bilinear sampler on the embedded grid ---- */
var G = D.grid;
function sample(m, lon, lat) {
  var fi = (lat - G.lat0) / G.dlat;
  if (fi < -0.5 || fi > G.nlat - 0.5) return NaN;
  var fj = ((((lon - G.lon0) % 360) + 360) % 360) / G.dlon;
  var i0 = Math.max(0, Math.min(G.nlat - 2, Math.floor(fi)));
  var ti = Math.max(0, Math.min(1, fi - i0));
  var j0 = Math.floor(fj) % G.nlon, j1 = (j0 + 1) % G.nlon, tj = fj - Math.floor(fj);
  var base = m * G.nlat * G.nlon, s = 0, w = 0;
  function acc(i, j, wt) {
    var v = D.field[base + i * G.nlon + j];
    if (v >= 0) { s += (v / 10) * wt; w += wt; }
  }
  acc(i0, j0, (1-ti)*(1-tj)); acc(i0, j1, (1-ti)*tj);
  acc(i0+1, j0, ti*(1-tj));   acc(i0+1, j1, ti*tj);
  return w > 0.25 ? s / w : NaN;
}

/* ---- south-polar stereographic inverse (view units -> lon/lat) ---- */
function invert(gx, gy) {
  var dx = gx - D.V / 2, ny = D.V / 2 - gy;
  var rho = Math.hypot(dx, ny);
  var lat = 2 * Math.atan2(rho, 2 * D.S) * 180 / Math.PI - 90;
  var lon = Math.atan2(dx, ny) * 180 / Math.PI;
  return [lon, lat, rho];
}

/* ---- map element ---- */
var mapEl = document.getElementById("pw-map");
mapEl.innerHTML =
  '<div style="font-size:12px;font-weight:700;color:#1f2730">Antarctica &mdash; mean wind speed' +
  ' <span style="font-weight:400;color:#7a848f;white-space:nowrap">&middot; ' + D.levelKm + ' km (' + D.levelHpa + ' hPa)</span></div>' +
  '<div id="pw-map-month" style="font-size:11px;color:#00aae6;font-weight:700;margin:1px 0 4px"></div>' +
  '<canvas id="pw-canvas" width="' + W + '" height="' + H + '"></canvas>' +
  '<div style="height:8px;border-radius:2px;margin-top:6px;background:linear-gradient(90deg,#440154,#3b528b,#21908c,#5cc863,#fde725)"></div>' +
  '<div id="pw-ticks" style="position:relative;height:12px;font-size:9px;color:#7a848f"></div>' +
  '<div style="font-size:9.5px;color:#98a1ab;margin-top:2px">m/s (values above ' + D.smax +
  ' clamp) &middot; contour lines every ' + D.step + ' m/s &middot; ' + D.note + '</div>';
var ticksEl = document.getElementById("pw-ticks");
for (var t = 0; t <= D.smax; t += D.step) {
  var sp = document.createElement("span");
  sp.style.cssText = "position:absolute;left:" + (t / D.smax * 100) + "%;transform:translateX(" +
    (t === 0 ? "0" : t === D.smax ? "-100%" : "-50%") + ")";
  sp.textContent = t;
  ticksEl.appendChild(sp);
}
var canvas = document.getElementById("pw-canvas"), ctx = canvas.getContext("2d");

function drawMap(m) {
  var img = ctx.createImageData(W, H), px = img.data;
  var band = new Int16Array(W * H).fill(-32768);
  for (var y = 0; y < H; y++) {
    for (var x = 0; x < W; x++) {
      var ll = invert(x / RES, y / RES);
      if (ll[2] > D.R60) continue;
      var v = sample(m, ll[0], ll[1]);
      if (!isFinite(v)) continue;
      var k = y * W + x;
      band[k] = Math.floor(v / D.step);
      var c = viridis(v / D.smax);
      px[k*4] = c[0]; px[k*4+1] = c[1]; px[k*4+2] = c[2]; px[k*4+3] = 255;
    }
  }
  var cand = {};
  for (y = 1; y < H; y++) {
    for (x = 1; x < W; x++) {
      var k2 = y * W + x, b0 = band[k2];
      if (b0 === -32768) continue;
      var l = band[k2-1], u = band[k2-W];
      var nb = (l !== -32768 && l !== b0) ? l : (u !== -32768 && u !== b0) ? u : b0;
      if (nb === b0) continue;
      px[k2*4] *= 0.45; px[k2*4+1] *= 0.45; px[k2*4+2] *= 0.45;
      var iso = Math.max(nb, b0) * D.step;
      (cand[iso] = cand[iso] || []).push(k2);
    }
  }
  ctx.clearRect(0, 0, W, H);
  ctx.putImageData(img, 0, 0);
  // coastline
  ctx.strokeStyle = "rgba(28,34,42,.55)";
  ctx.lineWidth = 1.1 * RES;
  ctx.lineJoin = "round";
  D.coast.forEach(function (line) {
    ctx.beginPath();
    for (var p = 0; p < line.length; p += 2) {
      if (p === 0) ctx.moveTo(line[0] * RES, line[1] * RES);
      else ctx.lineTo(line[p] * RES, line[p+1] * RES);
    }
    ctx.stroke();
  });
  // contour labels: up to two per level, spaced apart, along the local line
  var placed = [];
  ctx.font = "600 " + (7.5 * RES) + "px 'IBM Plex Mono', ui-monospace, monospace";
  ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.lineJoin = "round";
  Object.keys(cand).map(Number).sort(function (a, b) { return a - b; }).forEach(function (iso) {
    var pix = cand[iso];
    if (pix.length < 40) return;
    var done = 0, margin = 10 * RES;
    for (var q = 0; q < pix.length && done < 2; q++) {
      var kk = pix[(q * 7919) % pix.length];
      var lx = kk % W, ly = (kk - lx) / W;
      if (lx < margin || ly < margin || lx > W - margin || ly > H - margin) continue;
      if (Math.hypot(lx - W/2, ly - H/2) > D.R60 * RES - margin) continue;
      var clash = placed.some(function (p) {
        return Math.hypot(p.x - lx, p.y - ly) < (p.iso === iso ? 170 : 46) * RES;
      });
      if (clash) continue;
      var sxx = 0, syy = 0, sxy = 0, n = 0;
      var strd = Math.max(1, Math.floor(pix.length / 500));
      for (var r = 0; r < pix.length; r += strd) {
        var ddx = (pix[r] % W) - lx, ddy = Math.floor(pix[r] / W) - ly;
        var d2 = ddx*ddx + ddy*ddy;
        if (d2 > 0 && d2 < (14*RES)*(14*RES)) { sxx += ddx*ddx; syy += ddy*ddy; sxy += ddx*ddy; n++; }
      }
      var ang = n >= 3 ? 0.5 * Math.atan2(2 * sxy, sxx - syy) : 0;
      ctx.save(); ctx.translate(lx, ly); ctx.rotate(ang);
      ctx.lineWidth = 3 * RES; ctx.strokeStyle = "rgba(255,255,255,.9)";
      ctx.strokeText(String(iso), 0, 0);
      ctx.fillStyle = "#1f2730"; ctx.fillText(String(iso), 0, 0);
      ctx.restore();
      placed.push({ x: lx, y: ly, iso: iso });
      done++;
    }
  });
  document.getElementById("pw-map-month").textContent = MONTHS[m];
}

/* ---- months element: -70S line plot + slider, x-aligned ---- */
var moEl = document.getElementById("pw-months");
var THUMB = 14, PLOT_H = 96, PAD_T = 14, PAD_B = 16;
var series = DISP.map(function (m) { return D.line70[m]; });
var ymax = Math.max(5, Math.ceil(Math.max.apply(null, series) / 5) * 5);

function buildMonths() {
  var w = Math.max(200, moEl.clientWidth || 320);
  var xAt = function (i) { return THUMB / 2 + (w - THUMB) * i / 11; };
  var yAt = function (v) { return PAD_T + (PLOT_H - PAD_T - PAD_B) * (1 - v / ymax); };
  var pts = series.map(function (v, i) { return xAt(i).toFixed(1) + "," + yAt(v).toFixed(1); }).join(" ");
  var letters = DISP.map(function (m, i) {
    return '<text x="' + xAt(i).toFixed(1) + '" y="' + (PLOT_H - 4) +
      '" text-anchor="middle" font-size="9" fill="#98a1ab">' + MONTHS[m][0] + "</text>";
  }).join("");
  var di = DISP.indexOf(month);
  moEl.innerHTML =
    '<div style="font-size:11px;color:#4a545e;margin-bottom:2px">Mean speed along 70&deg;S' +
    ' <span style="color:#98a1ab">&middot; ' + D.levelKm + ' km, m/s</span></div>' +
    '<svg id="pw-plot" width="' + w + '" height="' + PLOT_H + '" style="display:block">' +
    '<line x1="' + xAt(0) + '" y1="' + yAt(0) + '" x2="' + xAt(11) + '" y2="' + yAt(0) + '" stroke="#d7dce2"/>' +
    // vertical viridis gradient: the line's color at any height equals the
    // map color of that wind speed (same 0..smax scale)
    '<defs><linearGradient id="pw-grad" gradientUnits="userSpaceOnUse"' +
    ' x1="0" y1="' + yAt(0) + '" x2="0" y2="' + yAt(ymax) + '">' +
    [0,1,2,3,4,5,6,7,8].map(function (i) {
      var c = viridis((ymax / D.smax) * i / 8);
      return '<stop offset="' + (i / 8 * 100) + '%" stop-color="rgb(' + c.join(",") + ')"/>';
    }).join("") + "</linearGradient></defs>" +
    '<line id="pw-guide" y1="' + PAD_T + '" y2="' + yAt(0) + '" stroke="#00aae6" stroke-dasharray="2,3"/>' +
    '<polyline points="' + pts + '" fill="none" stroke="url(#pw-grad)" stroke-width="2"/>' +
    '<circle id="pw-dot" r="3.4" fill="#00aae6"/>' +
    '<text id="pw-val" font-size="10" font-weight="700" fill="#1f2730" text-anchor="middle"' +
    ' stroke="#fff" stroke-width="3" paint-order="stroke"></text>' +
    letters + "</svg>" +
    '<input id="pw-slider" type="range" min="0" max="11" step="1" value="' + di + '" ' +
    'aria-label="Month (July to June)">' +
    '<div id="pw-cap" style="font-size:11px;color:#4a545e;margin-top:3px"></div>';
  document.getElementById("pw-slider").addEventListener("input", function () {
    month = DISP[+this.value];
    update();
  });
  update();

  function update() {
    var i = DISP.indexOf(month), x = xAt(i), v = series[i];
    var dot = document.getElementById("pw-dot");
    dot.setAttribute("cx", x); dot.setAttribute("cy", yAt(v));
    var g = document.getElementById("pw-guide");
    g.setAttribute("x1", x); g.setAttribute("x2", x);
    var tv = document.getElementById("pw-val");
    tv.setAttribute("x", Math.max(16, Math.min(w - 16, x)));
    tv.setAttribute("y", Math.max(9, yAt(v) - 8));
    tv.textContent = v.toFixed(1);
    document.getElementById("pw-cap").innerHTML =
      "<b>" + MONTHS[month] + "</b> &middot; " + v.toFixed(1) + " m/s mean along 70&deg;S";
    drawMap(month);
  }
}

buildMonths();
var rT;
window.addEventListener("resize", function () {
  clearTimeout(rT); rT = setTimeout(buildMonths, 150);
});
})();
</script>
</body>
</html>
"""


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--level-km", type=float, default=16.2,
                    help=f"altitude to bake in; snapped to nearest of {LEVELS_KM}")
    ap.add_argument("--lon-avg", type=int, default=2,
                    help="longitude block-mean downsampling factor (default 2 -> 4 deg)")
    ap.add_argument("--smax", type=int, default=30,
                    help="colorbar top, m/s (values above clamp; 0 = auto tier)")
    ap.add_argument("--out", default=None, help="output HTML path")
    args = ap.parse_args()

    payload = build_payload(args.level_km, args.lon_avg, args.smax or None)
    payload["coast"] = coast_polylines()
    out = Path(args.out or f"widget_antarctica_{payload['levelKm']}km.html")
    html = (TEMPLATE
            .replace("__KM__", str(payload["levelKm"]))
            .replace("__PAYLOAD__", json.dumps(payload, separators=(",", ":"))))
    out.write_text(html)
    print(f"wrote {out} ({out.stat().st_size / 1024:.0f} KiB) — "
          f"level {payload['levelKm']} km ({payload['levelHpa']} hPa), "
          f"scale 0–{payload['smax']} m/s")


if __name__ == "__main__":
    main()
