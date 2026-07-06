/** Region projections + THE single geographic->screen conversion boundary from
 * the handoff: project points, and rotate wind vectors (u east, v north) into
 * screen space (x right, y DOWN) via a local finite-difference basis. */
import { geoStereographic, geoPath, type GeoProjection } from "d3-geo";
import type { Region } from "../state";

export interface RegionView {
  vb: [number, number];
  projection: GeoProjection;
  path: ReturnType<typeof geoPath>;
  compass: boolean;
  center: [number, number]; // projection center [lon, lat]
  clipDeg: number;          // clipAngle -- the visible disc's angular radius
}

export function makeView(region: Region): RegionView {
  if (region === "greenland") {
    const vb: [number, number] = [200, 300];
    const projection = geoStereographic()
      .rotate([42, -72])                 // center ~[-42E, 72N], EPSG:3413-like
      .scale(340)
      .translate([vb[0] / 2, vb[1] / 2])
      .clipAngle(14);
    return { vb, projection, path: geoPath(projection), compass: true,
             center: [-42, 72], clipDeg: 14 };
  }
  const vb: [number, number] = [260, 245];
  const projection = geoStereographic()
    .rotate([0, 90])                     // south-polar aspect, EPSG:3031-like
    .scale(230)
    .translate([vb[0] / 2, vb[1] / 2])
    .clipAngle(32);
  return { vb, projection, path: geoPath(projection), compass: false,
           center: [0, -90], clipDeg: 32 };
}

/** Clamp latitude away from the exact poles, where the local east/north basis
 * (and hence rose orientation) degenerates -- lets station lists carry true
 * coordinates like the South Pole's -90.0. */
export const safeLat = (lat: number) => Math.max(-89.5, Math.min(89.5, lat));

/** Great-circle angular distance in degrees between two [lon, lat] points. */
export function angularDistanceDeg(a: [number, number], b: [number, number]): number {
  const r = Math.PI / 180;
  const s = Math.sin(((b[1] - a[1]) * r) / 2) ** 2 +
    Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(((b[0] - a[0]) * r) / 2) ** 2;
  return (2 * Math.asin(Math.min(1, Math.sqrt(s)))) / r;
}

/** Rotate a geographic wind vector at (lon,lat) into screen coords. */
export function vectorToScreen(
  p: GeoProjection, lon: number, lat: number, u: number, v: number,
): [number, number] {
  const eps = 0.05;
  const o = p([lon, lat]);
  const e = p([lon + eps / Math.max(0.05, Math.cos((lat * Math.PI) / 180)), lat]);
  const n = p([lon, Math.min(89.99, lat + eps)]);
  if (!o || !e || !n) return [u, -v];
  const norm = (d: [number, number]) => {
    const m = Math.hypot(d[0], d[1]) || 1; return [d[0] / m, d[1] / m] as [number, number];
  };
  const be = norm([e[0] - o[0], e[1] - o[1]]);   // local east in screen space
  const bn = norm([n[0] - o[0], n[1] - o[1]]);   // local north in screen space
  return [u * be[0] + v * bn[0], u * be[1] + v * bn[1]];
}
