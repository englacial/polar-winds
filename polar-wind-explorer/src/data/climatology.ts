/** THE swap point named in the design handoff: everything below this module is
 * presentation. Given (region, lat, lon, levelIdx, month, yearRange) it returns
 * the mean vector, mean speed, and rose distribution -- from the real ERA5 viz
 * stores when a manifest is configured, else from the synthetic model. */
import { httpsUrl, SYNTHETIC_ALLOWED, type Manifest } from "./contract";
import { read } from "./zarr";
// Only referenced behind `SYNTHETIC_ALLOWED && this.synthetic` guards: in a
// production build (manifest URL baked in) SYNTHETIC_ALLOWED folds to false,
// the branches are dead code, and this module is tree-shaken out entirely.
import { syntheticCell, syntheticRose } from "./synthetic";
import type { Region } from "../state";

export interface CellWind {
  u: number; v: number; speed: number;             // geographic components, m/s
  rose?: { freqs: number[]; classFractions: number[][] };
}

export interface LevelInfo { label: string; approxKm: number; idx: number }

export interface VortexTransition {
  hemisphere: "arctic" | "antarctic";
  window_year: number;
  level_hpa: number;
  spring_final: string | null; // ISO date
  fall_onset: string | null;
}

const HEMI: Record<Region, "arctic" | "antarctic"> = {
  greenland: "arctic", antarctica: "antarctic",
};

// Nominal geopotential heights (km) for the 16 configured pressure levels;
// replaced by per-station true heights from the manifest when available.
export const LEVELS_HPA = [1000, 925, 850, 700, 500, 400, 300, 250, 225, 200, 175, 150, 125, 100, 70, 50];
export const LEVELS_KM = [0.1, 0.75, 1.5, 3, 5.5, 7, 9, 10.4, 11.1, 11.8, 12.7, 13.6, 14.7, 16.2, 18.4, 20.5];
/** Map altitude presets (design: 10/12.5/15/17.5/20 km) to level indices. */
export const ALT_PRESETS: { label: string; levelIdx: number }[] = [
  { label: "20 km", levelIdx: 15 },
  { label: "18 km", levelIdx: 14 },
  { label: "16 km", levelIdx: 13 },
  { label: "14 km", levelIdx: 11 },
  { label: "12 km", levelIdx: 9 },
];

export class Climatology {
  constructor(private manifest: Manifest | null, private years: number[] = []) {}

  get synthetic(): boolean { return this.manifest === null; }
  get sectors(): number { return this.manifest?.viz.sectors ?? 12; }
  get speedClasses(): number { return this.manifest?.viz.speed_classes ?? 5; }
  get speedClassEdges(): number[] {
    return this.manifest?.viz.speed_class_edges_mps ?? [0, 5, 10, 15, 20];
  }

  private grid: Record<string, { lat0: number; dlat: number; nlat: number; lon0: number; dlon: number; nlon: number }> = {};
  private monthsCache: Record<string, Promise<boolean[]>> = {};

  /** Which months-of-year have data for this region: the pipeline only loads
   * each cap's seasonal window, so absent months are NaN in the viz stores. */
  monthsAvailable(region: Region): Promise<boolean[]> {
    if (this.synthetic) return Promise.resolve(Array(12).fill(true));
    const key = HEMI[region];
    if (!this.monthsCache[key]) {
      this.monthsCache[key] = (async () => {
        const g = await this.gridFor(region);
        const store = httpsUrl(this.manifest!.stores[`viz_${key}_monthly`].path);
        const li = Math.floor(g.nlat / 2), lj = Math.floor(g.nlon / 2);
        // one chunk: all 12 months at one mid-cap cell, one upper level
        const ms = await read(store, "mean_speed",
          [null, LEVELS_HPA.indexOf(100), [li, li + 1], [lj, lj + 1]]);
        return Array.from(ms.data as Float32Array, (x) => Number.isFinite(x));
      })();
    }
    return this.monthsCache[key];
  }

  /** Marginal speed-class distribution (over all sectors) for one
   * location/level/month, plus the exact stored P95. Class edges are the
   * fixed 0/5/10/15/20 m/s ranges shared with the rose legend. */
  async speedDistribution(region: Region, lat: number, lon: number,
                          levelIdx: number, month: number):
    Promise<{ shares: number[]; n: number; p95: number | null }> {
    const C = this.speedClasses;
    if (SYNTHETIC_ALLOWED && this.synthetic) {
      const w = syntheticCell(region, lat, lon, LEVELS_KM[levelIdx], month);
      const rose = syntheticRose(w.u, w.v, this.sectors);
      const shares = Array(C).fill(0);
      rose.freqs.forEach((f, s) =>
        rose.classFractions[s].forEach((fr, k) => { shares[k] += f * fr; }));
      return { shares, n: 0, p95: null };
    }
    const key = HEMI[region];
    const g = await this.gridFor(region);
    const [li, lj] = this.cellIndex(g, lat, lon);
    const store = httpsUrl(this.manifest!.stores[`viz_${key}_monthly`].path);
    const [r, p] = await Promise.all([
      read(store, "rose", [month, levelIdx, [li, li + 1], [lj, lj + 1], null, null]),
      read(store, "speed_p95", [month, null, [li, li + 1], [lj, lj + 1]]),
    ]);
    const counts = r.data as Uint16Array;
    const totals = Array(C).fill(0);
    for (let s = 0; s < this.sectors; s++)
      for (let k = 0; k < C; k++) totals[k] += counts[s * C + k];
    const n = totals.reduce((a, b) => a + b, 0);
    const p95 = (p.data as Float32Array)[levelIdx];
    return { shares: totals.map((t) => (n ? t / n : 0)), n,
             p95: Number.isFinite(p95) ? p95 : null };
  }

  /** Per-level below-terrain flags at one location (static mask; levels below
   * the ice sheet surface hold extrapolated data). */
  async belowSurface(region: Region, lat: number, lon: number): Promise<boolean[]> {
    if (this.synthetic) return Array(LEVELS_HPA.length).fill(false);
    const key = HEMI[region];
    const g = await this.gridFor(region);
    const [li, lj] = this.cellIndex(g, lat, lon);
    const store = httpsUrl(this.manifest!.stores[`viz_${key}_monthly`].path);
    const bs = await read(store, "below_surface", [null, [li, li + 1], [lj, lj + 1]]);
    return Array.from(bs.data as Int8Array, (v) => v === 1);
  }

  private coarseGrid: Record<string, Promise<{ lats: Float32Array; lons: Float32Array }>> = {};

  /** Whole-cap 2-degree mean vector field for one month/level (vector-field tab). */
  async coarseField(region: Region, levelIdx: number, month: number):
    Promise<{ lats: number[]; lons: number[]; u: Float32Array; v: Float32Array;
              speed: Float32Array; nlat: number; nlon: number } | null> {
    if (this.synthetic) return null;
    const key = HEMI[region];
    const store = httpsUrl(this.manifest!.stores[`viz_${key}_monthly_coarse`].path);
    if (!this.coarseGrid[key]) {
      this.coarseGrid[key] = (async () => {
        const lat = await read(store, "latitude", [null]);
        const lon = await read(store, "longitude", [null]);
        return { lats: lat.data as Float32Array, lons: lon.data as Float32Array };
      })();
    }
    const { lats, lons } = await this.coarseGrid[key];
    const [mu, mv, ms] = await Promise.all(
      ["mean_u", "mean_v", "mean_speed"].map((n) =>
        read(store, n, [month, levelIdx, null, null])),
    );
    return { lats: Array.from(lats), lons: Array.from(lons),
             u: mu.data as Float32Array, v: mv.data as Float32Array,
             speed: ms.data as Float32Array, nlat: lats.length, nlon: lons.length };
  }

  /** Whole-cap 2-degree scalar speed field (mean or block-pooled P95) for
   * the shaded-contour view; one small chunk per (month, level). */
  async coarseScalar(region: Region, name: "mean_speed" | "speed_p95",
                     levelIdx: number, month: number):
    Promise<{ lats: number[]; lons: number[]; values: Float32Array;
              nlat: number; nlon: number } | null> {
    if (this.synthetic) return null;
    const key = HEMI[region];
    const store = httpsUrl(this.manifest!.stores[`viz_${key}_monthly_coarse`].path);
    if (!this.coarseGrid[key]) {
      this.coarseGrid[key] = (async () => {
        const lat = await read(store, "latitude", [null]);
        const lon = await read(store, "longitude", [null]);
        return { lats: lat.data as Float32Array, lons: lon.data as Float32Array };
      })();
    }
    const { lats, lons } = await this.coarseGrid[key];
    const r = await read(store, name, [month, levelIdx, null, null]);
    return { lats: Array.from(lats), lons: Array.from(lons),
             values: r.data as Float32Array, nlat: lats.length, nlon: lons.length };
  }

  private transitionsCache: Promise<VortexTransition[]> | null = null;

  /** Per-window-year vortex transition dates (spring final reversal, fall
   * onset) at 10/70/100 hPa; either date may be null (no reversal defined). */
  async vortexTransitions(region: Region): Promise<VortexTransition[]> {
    if (this.synthetic) return [];
    const entry = this.manifest!.stores["viz_vortex_transitions"];
    if (!entry || entry.status === "missing") return [];
    if (!this.transitionsCache) {
      this.transitionsCache = fetch(httpsUrl(entry.path))
        .then((r) => { if (!r.ok) throw new Error(`${r.status}`); return r.json(); })
        .then((j) => j.transitions as VortexTransition[]);
    }
    const all = await this.transitionsCache;
    return all.filter((t) => t.hemisphere === HEMI[region]);
  }

  private async gridFor(region: Region) {
    const key = HEMI[region];
    if (!this.grid[key]) {
      const store = httpsUrl(this.manifest!.stores[`viz_${key}_monthly`].path);
      const lat = await read(store, "latitude", [null]);
      const lon = await read(store, "longitude", [null]);
      const la = lat.data as Float32Array, lo = lon.data as Float32Array;
      this.grid[key] = {
        lat0: la[0], dlat: la[1] - la[0], nlat: la.length,
        lon0: lo[0], dlon: lo[1] - lo[0], nlon: lo.length,
      };
    }
    return this.grid[key];
  }

  private cellIndex(g: { lat0: number; dlat: number; nlat: number; lon0: number; dlon: number; nlon: number }, lat: number, lon: number) {
    // reject locations beyond the grid edge by more than half a cell (both
    // visible discs extend slightly equatorward of the 60-degree data cap;
    // silently clamping there would show the edge cell's data at a wrong spot)
    const fi = (lat - g.lat0) / g.dlat;
    // allow up to one cell beyond the edge: the mean-pooled grid's last center
    // is at 89.625 deg, so the pole itself overhangs by a quarter cell and must
    // still resolve to the nearest cell; far-off locations (>0.5 deg beyond
    // coverage, e.g. a 58 deg pin) are rejected instead of silently clamped
    if (fi < -1.0 || fi > g.nlat) {
      throw new Error(`location ${lat.toFixed(1)} deg is outside data coverage`);
    }
    const li = Math.max(0, Math.min(g.nlat - 1, Math.round(fi)));
    const lonN = ((lon % 360) + 360) % 360;
    const lj = Math.max(0, Math.min(g.nlon - 1, Math.round((lonN - g.lon0) / g.dlon)));
    return [li, lj] as const;
  }

  /** Mean vector + rose for one location/level/month. */
  async cell(region: Region, lat: number, lon: number, levelIdx: number,
             month: number, yearRange: [number, number], signal?: AbortSignal): Promise<CellWind> {
    if (SYNTHETIC_ALLOWED && this.synthetic) {
      const w = syntheticCell(region, lat, lon, LEVELS_KM[levelIdx], month);
      return { ...w, rose: syntheticRose(w.u, w.v, this.sectors) };
    }
    const key = HEMI[region];
    const g = await this.gridFor(region);
    const [li, lj] = this.cellIndex(g, lat, lon);
    const fullRange = yearRange[0] === this.years[0] && yearRange[1] === this.years.at(-1);
    let u: number, v: number, speed: number;
    if (fullRange) {
      const store = httpsUrl(this.manifest!.stores[`viz_${key}_monthly`].path);
      const [mu, mv, ms] = await Promise.all(
        ["mean_u", "mean_v", "mean_speed"].map((n) =>
          read(store, n, [month, null, [li, li + 1], [lj, lj + 1]])),
      );
      // pick the requested level from the level-full tile
      u = (mu.data as Float32Array)[levelIdx];
      v = (mv.data as Float32Array)[levelIdx];
      speed = (ms.data as Float32Array)[levelIdx];
    } else {
      const store = httpsUrl(this.manifest!.stores[`viz_${key}_monthly_by_year`].path);
      const y0 = this.years.indexOf(yearRange[0]), y1 = this.years.indexOf(yearRange[1]);
      const [mu, mv, ms] = await Promise.all(
        ["mean_u", "mean_v", "mean_speed"].map((n) =>
          read(store, n, [[y0, y1 + 1], month, null, [li, li + 1], [lj, lj + 1]])),
      );
      const n = y1 - y0 + 1, L = LEVELS_HPA.length;
      const avg = (d: Float32Array) => {  // skip NaN years (final-year months)
        let s = 0, c = 0;
        for (let k = 0; k < n; k++) {
          const v = d[k * L + levelIdx];
          if (Number.isFinite(v)) { s += v; c++; }
        }
        return c ? s / c : NaN;
      };
      u = avg(mu.data as Float32Array); v = avg(mv.data as Float32Array);
      speed = avg(ms.data as Float32Array);
    }
    // rose: all-years histogram chunked (month,level, full cap)
    const store = httpsUrl(this.manifest!.stores[`viz_${key}_monthly`].path);
    const r = await read(store, "rose",
      [month, levelIdx, [li, li + 1], [lj, lj + 1], null, null]);
    const counts = r.data as Uint16Array; // shape (1,1,1,1,sectors,classes) flattened
    const S = this.sectors, C = this.speedClasses;
    const totals = new Array(S).fill(0); let grand = 0;
    const classFractions: number[][] = [];
    for (let s = 0; s < S; s++) {
      const cs = Array.from({ length: C }, (_, k) => counts[s * C + k]);
      const t = cs.reduce((a, b) => a + b, 0);
      totals[s] = t; grand += t;
      classFractions.push(t ? cs.map((c) => c / t) : new Array(C).fill(0));
    }
    return { u, v, speed,
      rose: { freqs: totals.map((t) => (grand ? t / grand : 0)), classFractions } };
  }

  /** Full months x levels mean field at one location (vertical profile). */
  async profile(region: Region, lat: number, lon: number,
                yearRange: [number, number], signal?: AbortSignal):
    Promise<{ u: number; v: number; speed: number }[][]> { // [level][month]
    const L = LEVELS_HPA.length;
    if (SYNTHETIC_ALLOWED && this.synthetic) {
      return LEVELS_KM.map((km) =>
        Array.from({ length: 12 }, (_, m) => syntheticCell(region, lat, lon, km, m)));
    }
    const key = HEMI[region];
    const g = await this.gridFor(region);
    const [li, lj] = this.cellIndex(g, lat, lon);
    const fullRange = yearRange[0] === this.years[0] && yearRange[1] === this.years.at(-1);
    if (fullRange) {
      const store = httpsUrl(this.manifest!.stores[`viz_${key}_monthly`].path);
      const [mu, mv, ms] = await Promise.all(
        ["mean_u", "mean_v", "mean_speed"].map((n) =>
          read(store, n, [null, null, [li, li + 1], [lj, lj + 1]])),
      );
      const at = (d: Float32Array, m: number, l: number) => d[m * L + l];
      return Array.from({ length: L }, (_, l) =>
        Array.from({ length: 12 }, (_, m) => ({
          u: at(mu.data as Float32Array, m, l),
          v: at(mv.data as Float32Array, m, l),
          speed: at(ms.data as Float32Array, m, l),
        })));
    }
    // partial year range: average the per-year monthly means, skipping NaN
    // years (e.g. months past the final year's valid_time_stop)
    const store = httpsUrl(this.manifest!.stores[`viz_${key}_monthly_by_year`].path);
    const y0 = this.years.indexOf(yearRange[0]), y1 = this.years.indexOf(yearRange[1]);
    const [mu, mv, ms] = await Promise.all(
      ["mean_u", "mean_v", "mean_speed"].map((n) =>
        read(store, n, [[y0, y1 + 1], null, null, [li, li + 1], [lj, lj + 1]])),
    );
    const n = y1 - y0 + 1;
    const avg = (d: Float32Array, m: number, l: number) => {
      let s = 0, c = 0;
      for (let k = 0; k < n; k++) {
        const v = d[(k * 12 + m) * L + l];
        if (Number.isFinite(v)) { s += v; c++; }
      }
      return c ? s / c : NaN;
    };
    return Array.from({ length: L }, (_, l) =>
      Array.from({ length: 12 }, (_, m) => ({
        u: avg(mu.data as Float32Array, m, l),
        v: avg(mv.data as Float32Array, m, l),
        speed: avg(ms.data as Float32Array, m, l),
      })));
  }
}
