/** Viridis interpolation -- identical stop list to the design prototype. */
const STOPS = ["#440154","#472d7b","#3b528b","#2c728e","#21908c","#27ad81","#5cc863","#aadc32","#fde725"];
const RGB = STOPS.map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)));

export function viridisRGB(t: number): [number, number, number] {
  t = Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0;
  const x = t * (RGB.length - 1), i = Math.floor(x), f = x - i;
  const a = RGB[i], b = RGB[Math.min(i + 1, RGB.length - 1)];
  const m = (k: number) => Math.round(a[k] + (b[k] - a[k]) * f);
  return [m(0), m(1), m(2)];
}

export function viridis(t: number): string {
  const [r, g, b] = viridisRGB(t);
  return `rgb(${r},${g},${b})`;
}

/** Snap a data max to a tiered color domain: dynamic enough that winter
 * vortex views don't clamp, but coarse enough that colors stay comparable
 * across nearby selections (a continuously auto-scaled domain would repaint
 * meaning on every click). */
export const speedTier = (vmax: number): number =>
  vmax <= 30 ? 30 : vmax <= 45 ? 45 : vmax <= 60 ? 60 : 90;

/** Rose speed-class swatches: 0-5 / 5-10 / 10-15 / 15-20 / 20+ m/s (viridis, low->high). */
export const ROSE_COLORS = [viridis(0.12), viridis(0.32), viridis(0.52), viridis(0.72), viridis(0.92)];
export const ROSE_CLASS_LABELS = ["0–5 m/s", "5–10 m/s", "10–15 m/s", "15–20 m/s", "20+ m/s"];

/** Class labels derived from contract-supplied lower edges (last open-ended). */
export const classLabels = (edges: number[]): string[] =>
  edges.map((e, i) =>
    i < edges.length - 1 ? `${e}–${edges[i + 1]} m/s` : `${e}+ m/s`);
