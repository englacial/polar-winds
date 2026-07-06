# Visualization Architecture & Pipeline Addendum

Companion to `era5_polar_cache_instructions.md`. Two parts:
(A) an **addendum** modifying the data pipeline to serve a browser directly, and
(B) the **visualization stack** implementing the Polar Wind Explorer design handoff as a
fully client-side web app with no infrastructure beyond the GCS cache.

Feasibility summary: all interactions in the design read *precomputed climatology*
(small, chunk-addressable), so a static single-page app reading Zarr over HTTPS from GCS
satisfies every view. No API server exists in this architecture. The pipeline repo and
the viz repo remain separate and communicate only through `manifest.json` (the Data
Contract), so alternative visualization layers can be plugged in later.

---

## Part A — Pipeline addendum (changes to the previous instructions)

### A1. Package management: uv

The pipeline repo uses **uv**, not pip/requirements.txt:

- `pyproject.toml` + committed `uv.lock` define the environment; `uv sync --frozen` in dev.
- Dockerfile (for Cloud Batch) installs uv and runs `uv sync --frozen` — the lockfile is
  the replicability guarantee:

```dockerfile
FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev
COPY src/ src/
COPY config/ config/
ENTRYPOINT ["uv", "run", "--no-sync", "python"]
```

Replace `env/requirements.txt` in the repo layout with `pyproject.toml` + `uv.lock`.

### A2. Extended level set (design needs surface → 20 km)

The dashboard's vertical profile spans surface to 20 km; the original 8-level extraction
tops out near 18.5 km and has nothing below ~9.5 km. Because the source store's chunks
contain **all 37 levels**, adding levels does not change Stage 1 transfer at all — only
cache size. Update `params.yaml`:

```yaml
levels_hpa: [1000, 925, 850, 700, 500, 400, 300,          # surface -> ~9 km context
             250, 225, 200, 175, 150, 125, 100, 70,       # mission band (unchanged)
             50]                                           # ~20.5 km ceiling
```

Consequences: cube grows to roughly **120–140 GB compressed** on GCS (~$3–4/month).
Levels below ~700 hPa intersect terrain over the ice sheets (Summit is at ~3.2 km); ERA5
provides values there but they are subsurface extrapolations — Stage 2 must add a
`below_surface` boolean mask (compare level geopotential height against surface
geopotential from the source store's `geopotential_at_surface` static variable, or
surface elevation) so the UI can gray those cells out. Report levels to the UI as
**geopotential height above ground** per station (z/g minus surface elevation), since the
design's altitude arrays are explicitly meant to be replaced with actual level heights.

### A3. Browser-facing data products (new Stage 3 outputs)

The design's data contract (`windAt(...)` per rose and per heatmap cell, monthly
climatology, click-anywhere roses) requires products the original Stage 3 lacked. Add,
under `viz/` in the output prefix:

1. **`viz/{hemi}_monthly.zarr`** — all-years monthly climatology on the 0.5° cap:
   - `mean_u`, `mean_v`, `mean_speed`, `speed_p95` — float32, dims
     `(month: 12, level: 16, lat, lon)`. `mean_u/v` are means of components (mean vector
     → direction via `atan2`); `mean_speed` is the mean of `hypot(u,v)` (label both in
     attrs — they differ and the UI must say which it shows).
   - `rose` — uint16 counts, dims `(month, level, lat, lon, sector: 12, speed_class: 3)`.
     Sector convention: direction wind blows FROM, sector 0 centered on north, clockwise.
     Speed-class edges **per level**, chosen from the data (e.g. terciles of the
     all-cap speed distribution at that level), stored as a `speed_class_edges`
     coordinate — fixed 5/12 m/s thresholds are meaningless at 150 hPa where the design
     itself anticipates this.
   - ~0.7 GB/hemisphere uncompressed; compresses well (sparse histograms).
2. **`viz/{hemi}_monthly_by_year.zarr`** — `mean_u`, `mean_v`, `mean_speed` only, with a
   leading `year: 10` dim (~1 GB/hemi). This powers the handoff's "year-range control"
   extension **client-side**: the browser averages the selected years' monthly vectors
   in milliseconds. Roses remain all-years (per-year per-cell roses would 10× the store
   for marginal value; revisit if needed).
3. **Chunk layout — align to the view that reads each array:**
   - `mean_*` (profile + map + year-range reads): chunks
     `{month: 12, level: 16, lat: 8, lon: 16}` (~98 KB) — one fetch yields a complete
     altitude×month profile for a neighborhood. For `_by_year` include `year: 10` in the
     chunk (~1 MB) so a year-range query is still one fetch per tile.
   - `rose` (map view: one month+level, ~12 stations): chunks
     `{month: 1, level: 1, lat: 61, lon: 90, sector: 12, speed_class: 3}` (~0.4 MB/hemi
     cap) — the whole cap's roses for the current selection arrive in one or two fetches,
     making station clicks and pin-drops instant with client caching.
4. **Vector-field view support** (the static-concepts file's full-field arrow view):
   don't stream the full 0.5° field; add `viz/{hemi}_monthly_coarse.zarr` — the `mean_*`
   arrays downsampled to 2° (~2,700 cells/hemi), single chunk per (month, level),
   ~11 KB per fetch.

### A4. Browser-compatible storage settings (apply to `viz/` stores)

- **Codec: gzip (zlib) or zstd — never blosc** for anything the browser reads. JS
  decoders for blosc are unreliable; zarrita.js handles gzip natively and zstd via wasm.
  The private analysis stores (`cube/`, `stats/`) may keep zstd/blosc as before.
- Zarr **v3, consolidated metadata** (one request on open).
- Set `Cache-Control: public, max-age=31536000, immutable` object metadata on everything
  under a version prefix — paths are versioned, so browsers/CDNs may cache forever.
- **CORS on the bucket** (required for browser reads):

```json
[{"origin": ["*"],
  "method": ["GET", "HEAD"],
  "responseHeader": ["Content-Type", "Range"],
  "maxAgeSeconds": 3600}]
```

  `gcloud storage buckets update gs://BUCKET --cors-file=cors.json`

- **Access:** make `viz/` (and `manifest.json`) public-read
  (`allUsers: objectViewer` — grant at a folder/managed-prefix level or use a separate
  public bucket). The 6-hourly `cube/` can remain private. Note the explicit tradeoff:
  no-infra client-side access requires the climatology to be public. If that is ever
  unacceptable, the escape hatch is a Cloud Run proxy (Part B6) — not signed URLs, which
  would themselves need a signing service.
- `manifest.json` gains a `viz` section listing the three stores, their dims, level
  heights (m AGL per station and nominal), sector/speed-class conventions, and the
  station list with real lat/lon (see B4).

---

## Part B — Visualization layer (separate repo: `polar-wind-explorer`)

### B1. Stack

- **Vite + React + TypeScript** SPA. No backend, no SSR.
- **D3** for all SVG: `d3-geo` (projections + coastline paths), `d3-scale` /
  `d3-scale-chromatic` (`d3.interpolateViridis` matches the design's colormap exactly),
  `d3-shape` for rose petals. React owns the DOM; D3 is used for math/scales/paths only
  (no d3 selections mutating React-rendered nodes).
- **zarrita.js** (`zarrita` npm package) for Zarr v3 reads over HTTPS
  (`https://storage.googleapis.com/BUCKET/...`), with its gzip/zstd codecs.
- **topojson-client** + Natural Earth 1:50m land (pre-clipped to the two regions at build
  time, committed as small topojson assets) for real coastlines per the handoff.
- Projections: polar stereographic via `d3.geoStereographic()` — Greenland centered
  ~[-42, 72] (EPSG:3413-like), Antarctica pole-centered (EPSG:3031-like). One shared
  helper converts (lat, lon) → screen and rotates wind vectors into screen space
  (screen y = south: `y = -v` after projection-local rotation) — the single conversion
  boundary the handoff specifies.
- Package management: this is a Node project — **pnpm** (uv is Python-only). Lockfile
  committed. `pnpm build` → static `dist/`.
- Tests: vitest for the data-access layer (mock fetch) and the rose-binning math.

### B2. Why client-side is sufficient (sizing)

Per interaction, the app fetches:

| Interaction | Reads | Approx bytes |
|---|---|---|
| Initial load (region default view) | consolidated metadata + rose chunk (month, level) + mean-tile chunks for stations | ~1–2 MB |
| Month or altitude change | 1 rose chunk (+ cached tiles) | ~0.4 MB |
| Station click / pin drop | mean-tile chunk for that neighborhood (often cached) | ~100 KB |
| Vertical profile render | 1 mean-tile chunk (all months × levels) | ~100 KB |
| Year-range change | by-year tile chunks for visible stations | ~1 MB, then client math |
| Vector-field tab | 1 coarse chunk | ~11 KB |

With an in-app LRU cache keyed by chunk, common flows settle to zero network after a few
clicks. Nothing here needs a server; the heaviest realistic session is a few tens of MB.

### B3. App structure

```
polar-wind-explorer/
  src/data/contract.ts      # fetch + parse manifest.json; typed store handles
  src/data/zarr.ts          # zarrita open/read + chunk LRU cache
  src/data/climatology.ts   # windAt()-equivalent: (region, lat, lon, levelIdx, month,
                            #   yearRange) -> {u, v, speed, rose} — THE swap point from
                            #   the design handoff; everything below it is presentation
  src/geo/projection.ts     # stereographic projections + vector rotation to screen
  src/components/...        # ControlsCard, WindRoseMap, RoseGlyph, VerticalProfile,
                            #   Legend — geometry/colors/tokens ported from the .dc.html
                            #   renderVals() reference
  src/state.ts              # {region, month, levelIdx, station, custom, yearRange}
  public/geo/*.topojson     # pre-clipped coastlines
```

Implementation notes tied to the handoff:
- Reproduce tokens exactly (IBM Plex, `#d9662a` accent, card styles, segmented buttons).
- Rose radial scale: keep frequency→radius with a max-frequency cap; recompute the cap
  from real data (the prototype's 36% was synthetic) and put guide rings at data-driven
  round fractions.
- Replace the fixed 0–60 m/s viridis domain: winter-stratosphere means exceed 60 m/s.
  Use a per-region-per-level domain from `speed_p95` (provided in the viz store), keep
  the legend labeled with the actual max.
- Honor `below_surface`: gray hatch those profile cells.
- Async states the prototype lacks: per-panel loading shimmer while chunks resolve;
  error state with retry; all fetches abortable (rapid month scrubbing cancels stale
  requests).
- Sanity check from the handoff: Antarctic winds strong in JJA, Greenland's in DJF —
  encode as a startup dev-mode assertion against the loaded data.

### B4. Stations

Real coordinates for the handoff's station list go into `manifest.json` (pipeline side,
so all consumers share them): Summit (72.58N, 38.46W), Pituffik/Thule (76.53N, 68.75W),
Station Nord (81.60N, 16.66W), Tasiilaq (65.61N, 37.64W), Kangerlussuaq (67.02N,
50.72W), Narsarsuaq (61.16N, 45.42W); Amundsen–Scott (90S), Vostok (78.46S, 106.84E),
Concordia/Dome C (75.10S, 123.35E), McMurdo (77.85S, 166.67E), Casey (66.28S, 110.53E),
Mawson (67.60S, 62.87E). Lookups snap to nearest 0.5° cell.

### B5. Hosting & deploy

- Static `dist/` deployed to **GitHub Pages** (simplest; repo CI builds on tag) or to the
  GCS bucket itself as a static site — either way, zero standing infrastructure.
- CI (GitHub Actions): typecheck, unit tests, build, deploy. A nightly smoke job loads
  the manifest and one chunk from each viz store to catch pipeline/contract drift.
- Config: the only runtime setting is the manifest URL (`VITE_MANIFEST_URL`), so the same
  build can point at `v1`, `v2`, or a staging prefix.

### B6. When client-side stops being enough (escape hatch, not built now)

Add a thin server only if one of these appears: (a) access must be restricted
(Cloud Run + IAP proxying GCS), (b) users need arbitrary aggregations over the 6-hourly
cube that can't be precomputed (Cloud Run FastAPI or xpublish over the cube, scale-to-
zero), or (c) very wide public traffic (put Cloud CDN in front of the bucket — still
serverless). All three slot in behind `src/data/` without touching components, which is
the point of keeping the contract boundary where it is.

---

## Execution order

1. Pipeline agent: apply Part A (uv migration, level list, viz products, codecs, CORS,
   public prefix, manifest v-section). Re-run Stage 3 only — Stages 1–2 need re-running
   solely for the new levels, which changes Stage 1 outputs; do levels first.
2. Viz agent: scaffold `polar-wind-explorer`, implement `src/data/` against the manifest,
   then port the design from the `.dc.html` references per the handoff README.
3. Integration check: the nightly smoke test plus the JJA/DJF sanity assertion.
