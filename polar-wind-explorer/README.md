# polar-wind-explorer

Client-side viewer for the polar wind climatology. No backend: the app
streams Zarr chunks over HTTPS directly from GCS viz stores, discovered via
`manifest.json`. Each interaction fetches ~0.1–2 MB.

## Run

```bash
npm ci
npm run prepare-geo     # fetch Natural Earth coastlines into public/geo/
npm run dev             # -> http://localhost:5173
```

Three modes, selected by environment variables at dev/build time:

| mode | configuration |
|---|---|
| **Synthetic** (default) | no env vars — runs on synthetic built-in wind data for UI development work only |
| **Live bucket** | `VITE_MANIFEST_URL=https://storage.googleapis.com/ice-infrastructure-era5-polar/era5-polar/v1/manifest.json` (store URLs default to `https://storage.googleapis.com/`) |
| **Local mirror** | copy `viz/` + `manifest.json` under `public/preview-data/<bucket>/era5-polar/v1/`, then `VITE_MANIFEST_URL=/preview-data/<bucket>/era5-polar/v1/manifest.json VITE_STORE_BASE_URL=/preview-data/` |

`VITE_STORE_BASE_URL` is only needed when stores are served from somewhere
other than `storage.googleapis.com`; relative values are resolved against the
page origin. Note `vite.config.ts` sets `appType: "mpa"` deliberately: Zarr
omits chunk files that are entirely fill-value, and zarrita relies on those
requests returning **404** — an SPA history fallback that answers with
`index.html` breaks reads.

## Features

- Wind-rose map and 2° vector-field tabs, shared wheel-zoom/drag-pan (glyphs
  stay constant size; pin-drop and station-select survive the transform)
- Roses and profile arrows drawn in the map-projection frame with per-station
  red true-north indicators (on polar projections, "up" is not north)
- Vertical profile (surface → 20 km, altitudes above MSL) with below-terrain
  cells hatched
- Speed-class histogram with the exact stored P95 marked (P5/P50 are not
  shown — five coarse classes cannot place them honestly)
- Large wind rose for the selected station with binning explanation
- Vortex-transition calendar (spring reversal / fall onset per year, range +
  median), axis July-anchored for the Antarctic
- Month buttons gray out where a region has no data (probed from the store,
  not hardcoded)
- One shared speed color scale across plots: auto-tiered 30/45/60/90 m/s with
  a manual clamp selector in the legends
- Stations, years, and speed-class edges all come from the manifest (fallbacks
  keep synthetic mode working); year-range selection averages the per-year
  store — distribution plots pool all years and say so

## Architecture notes

- `src/data/contract.ts` — manifest loading; the manifest is the only source
  of store paths
- `src/data/climatology.ts` — all Zarr reads (via `src/data/zarr.ts`,
  zarrita pinned to `open.v3`) and the synthetic fallback; everything above
  is presentation
- `src/geo/projection.ts` — the single geographic→screen boundary
  (stereographic projections; `vectorToScreen` finite-difference basis;
  `safeLat` pole clamp)
- `src/components/` — one file per panel

## Deploy (GitHub Pages)

`vite.config.ts` uses `base: "./"`, so the build is path-independent:

```bash
VITE_MANIFEST_URL=https://storage.googleapis.com/ice-infrastructure-era5-polar/era5-polar/v1/manifest.json \
npm run build          # -> dist/
```

Publish `dist/` with any Pages workflow (`actions/deploy-pages`). The bucket
must allow public read and CORS from the Pages origin (see
`../polar-strato-cache/env/cors.json`). Pages returns real 404s for missing
fill-value chunks, which is exactly what zarrita needs.

## Tests

```bash
npx tsc -b && npm test
```
