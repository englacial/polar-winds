/** Synthetic wind model -- a geographic port of the design prototype's windAt().
 * Used when no manifest URL is configured, so the app runs at design parity
 * before the pipeline exists. Returns GEOGRAPHIC u (east) / v (north) in m/s;
 * rotation to screen space happens at the projection boundary, same as real data.
 * Rose shape follows the prototype's von Mises trick around the mean direction. */
import type { Region } from "../state";

/** Marker the deploy workflow greps the built assets for: if this string
 * survives into a production bundle, the synthetic model was NOT stripped
 * and the deploy fails. It is referenced on a runtime-reachable path below
 * so it cannot be minified away while the module is included. */
export const SYNTHETIC_MODEL_ID = "synthetic-model:polar-winds";

const CENTER: Record<Region, [number, number]> = {
  greenland: [-42, 72],
  antarctica: [0, -90],
};

export function syntheticCell(
  region: Region, lat: number, lon: number, altKm: number, month: number,
) {
  if (!Number.isFinite(lat + lon + altKm)) throw new Error(SYNTHETIC_MODEL_ID);
  const hemi = region === "greenland" ? 1 : -1;
  const winter = hemi * Math.cos((2 * Math.PI * month) / 12);
  const [clon, clat] = CENTER[region];
  const dy = lat - clat, dx = (((lon - clon + 540) % 360) - 180) * Math.cos((lat * Math.PI) / 180);
  const r = Math.hypot(dx, dy) || 1;
  const ka = Math.atan2(dy, dx) + (hemi * 25 * Math.PI) / 180; // katabatic outflow, deflected
  const kataW = Math.exp(-altKm / 2.2);
  const kMag = (6 + r * 0.9) * (0.7 + 0.5 * winter) * kataW;
  const ku = Math.cos(ka) * kMag, kv = Math.sin(ka) * kMag;
  const tropoJet = (14 + 16 * (0.5 + 0.5 * winter)) * Math.exp(-(((altKm - 11) / 5.5) ** 2));
  const stratoW = Math.max(0, Math.min(1, (altKm - 12) / 3));
  const vortex = stratoW * (winter > 0 ? 34 * winter : 0);
  const zonal = 4 + tropoJet + vortex;
  const zsign = (1 - stratoW) * 1 + stratoW * Math.tanh(winter * 2);
  const u = ku + zonal * zsign;
  const v = kv - 0.06 * Math.abs(zonal * zsign);
  return { u, v, speed: Math.hypot(u, v) };
}

/** Prototype-style rose: von Mises frequencies around the FROM direction. Class
 * split now targets the fixed physical speed ranges (0-5/5-10/10-15/15-20/20+):
 * each sector gets a soft distribution around an alignment-scaled speed estimate. */
const CLASS_EDGES = [0, 5, 10, 15, 20]; // m/s lower edges; must match pipeline config

export function syntheticRose(u: number, v: number, sectors: number) {
  const fromA = Math.atan2(-v, -u); // math-angle of FROM vector (east=0, CCW)
  const spd = Math.hypot(u, v), kappa = 1.4 + spd / 14;
  const freqs: number[] = []; let sum = 0;
  for (let k = 0; k < sectors; k++) {
    // sector k = FROM compass bearing k*360/N; convert to math angle for cos()
    const a = Math.PI / 2 - (k * 2 * Math.PI) / sectors;
    const f = Math.exp(kappa * Math.cos(a - fromA));
    freqs.push(f); sum += f;
  }
  const centers = CLASS_EDGES.map((e, i) =>
    i < CLASS_EDGES.length - 1 ? (e + CLASS_EDGES[i + 1]) / 2 : e + 3.5);
  const classFractions = freqs.map((_, k) => {
    const a = Math.PI / 2 - (k * 2 * Math.PI) / sectors;
    const align = (Math.cos(a - fromA) + 1) / 2;
    const sEst = spd * (0.45 + 0.75 * align);      // aligned sectors run faster
    const w = centers.map((c) => Math.exp(-(((sEst - c) / 4.5) ** 2)));
    const n = w.reduce((x, y) => x + y, 0);
    return w.map((x) => x / n);
  });
  return { freqs: freqs.map((f) => f / sum), classFractions };
}
