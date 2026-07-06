# ERA5 Polar Stratosphere Cache — Build Instructions for Claude Code

## Objective

Build a replicable, three-stage pipeline on GCP that extracts a 10-year, 6-hourly subset
of ERA5 (winds, temperature, humidity, geopotential) for the polar lower stratosphere,
caches it as analysis-ready Zarr on Google Cloud Storage, and precomputes seasonal
statistics. The output stays on GCS and is streamed on demand by downstream consumers.

**Separation of concerns (hard requirement):** this pipeline produces *data products
only*, exposed through the Data Contract in the final section. No plotting, no dashboards,
no visualization dependencies anywhere in this repo. Visualization layers (specs arriving
separately from Claude Design) consume the GCS Zarr stores through the contract and can be
swapped without touching this code.

## Scientific scope

- **Purpose:** climatological distributions of wind speed/direction (plus temperature and
  relative humidity) at 10–16 km altitude over polar regions, for mission planning.
- **Regions:** polar caps 60–90°N (Arctic/Greenland) and 60–90°S (Antarctica).
- **Seasons ("summer" for each hemisphere, with margin):**
  - Arctic window: **Apr 1 – Oct 31** each year
  - Antarctic window: **Oct 1 – Apr 30** (spans year boundary; label a window by the year
    it starts, e.g. window 2018 = 2018-10-01 → 2019-04-30)
- **Years:** most recent 10 complete years available in the source at build time
  (parameterized in config; verify against the store's `valid_time_stop` attribute).
- **Levels:** 250, 225, 200, 175, 150, 125, 100, 70 hPa (≈9.5–18.5 km; margin on both sides).
- **Variables:** `u_component_of_wind`, `v_component_of_wind`, `temperature`,
  `geopotential`, relative humidity (see verification step — may need deriving).
- **Temporal resolution:** 6-hourly (00/06/12/18 UTC).
- **Spatial resolution of cache:** coarsened to 0.5° (mean-pool 2×2 from native 0.25°).
  Keep 0.25° only if config flag `keep_native_resolution: true` (quadruples cache size).

## Source dataset

`gs://gcp-public-data-arco-era5/ar/full_37-1h-0p25deg-chunk-1.zarr-v3`
(anonymous access; open with `xarray.open_zarr(..., storage_options=dict(token='anon'))`).

Critical layout facts that drive the design — do not fight them:

- Chunking is `{'time': 1, 'latitude': 721, 'longitude': 1440, 'level': 37}`,
  154 MB uncompressed per variable per timestep. **Every timestep read pulls the full
  globe and all 37 levels.** Spatial/level subsetting does not reduce transfer;
  time subsetting does (6-hourly sampling reads only the chunks touched).
- The two seasonal windows jointly cover the whole calendar, so one pass reads all
  6-hourly timesteps: 14,600 over 10 years. At 5 variables this is **~11.2 TB logical
  read** (~6–8 TB on the wire). This is why Stage 1 must run in **us-central1**
  (colocated with the bucket; intra-region reads are free and fast). Never run the full
  extraction from a laptop.
- Extract **both polar caps in the same pass** — the global chunks are being read anyway.
- Select variables/levels/latitudes *lazily before load*; load one timestep-batch at a
  time; write incrementally.

## Pre-flight verification (do this before writing pipeline code)

1. Open the store; print `ds.attrs['valid_time_start']`, `valid_time_stop`, and the
   variable list. Confirm the five variables exist. If `relative_humidity` is absent,
   confirm `specific_humidity` exists and plan to derive RH in Stage 2 from q, T, p
   (use MetPy `relative_humidity_from_specific_humidity`; note that at these cold
   temperatures saturation w.r.t. **ice** is the physically relevant reference — compute
   RH w.r.t. ice as the primary field and record this in metadata).
2. Confirm the chunking above via `ds['u_component_of_wind'].encoding` / `.chunks`.
3. **Smoke test:** run the Stage 1 extraction for a single week, end to end, on a small
   VM or notebook. Verify output dims, coords, values (spot-check: winter Antarctic
   100 hPa zonal-mean u at 60°S should be strongly westerly, ~20–40+ m/s; summer should
   be easterly). Only then launch the full job.
4. Record source store attrs (including `last_updated`) into the manifest for provenance.

## Architecture

```
Stage 1 (Cloud Batch, us-central1)   ARCO ERA5  →  raw polar subset, per-year Zarr pieces
Stage 2 (Cloud Batch or Cloud Run)   pieces     →  consolidated "sample cube" Zarr per hemisphere
                                                    + derived fields + vortex indices
Stage 3 (Cloud Run job or local)     cube       →  precomputed statistics Zarr stores
```

All outputs land in one versioned GCS prefix (see Data Contract). Every stage is
idempotent and resumable; re-running skips work that is already complete and validated.

## Repository layout

```
polar-strato-cache/
  README.md                  # quickstart: 3 commands to reproduce everything
  config/params.yaml         # THE single source of truth (below)
  env/Dockerfile             # pinned python env; used by all Batch/Run jobs
  env/requirements.txt       # xarray, zarr, gcsfs, dask, numpy, pandas, metpy, pyyaml
  src/extract.py             # Stage 1 worker: --year YYYY
  src/build_cube.py          # Stage 2
  src/vortex_indices.py      # transition-date computation (called by Stage 2)
  src/compute_stats.py       # Stage 3
  src/validate.py            # post-stage checks; also runs standalone
  src/contract.py            # writes/updates manifest.json
  batch/submit_stage1.sh     # gcloud batch submit; array job over years
  batch/submit_stage2.sh
  batch/submit_stage3.sh
  tests/test_smoke.py        # the one-week end-to-end smoke test
  DATA_CONTRACT.md           # copy of the contract section, kept in sync
```

Pin every dependency version in `requirements.txt`. The Dockerfile is the replicability
guarantee: `docker build` + the three submit scripts must reproduce the entire dataset
from a clean project given only `params.yaml`.

## config/params.yaml (single source of truth)

```yaml
project_id: <FILL>
region: us-central1
bucket: <FILL>                # created in us-central1, Standard class
output_prefix: era5-polar/v1  # bump version on any breaking schema change
source_store: gs://gcp-public-data-arco-era5/ar/full_37-1h-0p25deg-chunk-1.zarr-v3
years: [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025]  # verify availability
levels_hpa: [250, 225, 200, 175, 150, 125, 100, 70]
variables: [u_component_of_wind, v_component_of_wind, temperature,
            geopotential, relative_humidity]   # extract.py falls back to specific_humidity
time_step_hours: 6
caps:
  arctic:    {lat_min: 60,  lat_max: 90,  window: {start: "04-01", end: "10-31"}}
  antarctic: {lat_min: -90, lat_max: -60, window: {start: "10-01", end: "04-30"}}
coarsen_to_deg: 0.5
keep_native_resolution: false
stats:
  window_days: 14
  window_step_days: 7
  percentiles: [5, 25, 50, 75, 95]
  wind_rose: {n_dir_bins: 16, speed_bins_mps: [0,5,10,15,20,25,30,40,50,70,100]}
```

## Stage 1 — extraction (Cloud Batch array job)

- `extract.py --year YYYY` processes one calendar year: open source store lazily, select
  6-hourly times for that year, the 8 levels, the 5 variables, and both latitude bands;
  coarsen to 0.5°; write `gs://{bucket}/{prefix}/raw/{hemi}/year={YYYY}.zarr` for each
  hemisphere (full calendar year here; window trimming happens in Stage 2 — this keeps
  Stage 1 dumb and lets windows be adjusted later without re-extracting).
- Loop over the year in **batches of ~24–48 timesteps** (streaming ~20–40 GB logical per
  batch across 5 vars); `.load()` the batch, coarsen, append along `time` to the year
  store. Do not build one giant dask graph for the whole year.
- **Checkpointing:** after each successful batch append, write a sidecar
  `_progress.json` (last committed timestamp). On start, if the year store exists, resume
  from the checkpoint. A completed year gets `_complete.json` with row counts and a
  values checksum of a fixed sample slice; workers skip complete years.
- Submit as a **Cloud Batch array job, one task per year** (10 parallel tasks),
  Spot instances, `e2-standard-8` or `n2-standard-8` per task, us-central1. Spot
  preemption is safe because of the checkpointing. Expected wall time: roughly 1–3 h
  per year-task depending on throughput; total cost a few dollars.
- Validation (in-task, end of year): time axis complete at 6 h spacing, no all-NaN
  slabs, u/v magnitudes physically plausible (|wind| < 150 m/s).

## Stage 2 — consolidated sample cube

Per hemisphere, read the year pieces, trim to the seasonal window, and write one
consolidated store: `gs://{bucket}/{prefix}/cube/{hemi}.zarr`.

- **Rechunk for the read pattern of interactive analysis** (long time series at a point/
  region): chunks `{time: <one full window ≈ 852 steps>, level: 1, latitude: 61,
  longitude: 90}` ≈ 19 MB/chunk. This is the single most important performance decision;
  the source layout (1 timestep per chunk) must not leak into the cube.
- Add derived variables computed once here:
  - `wind_speed = hypot(u, v)`; `wind_dir` = meteorological convention (direction wind
    blows FROM, degrees clockwise from north): `(270 - degrees(atan2(v, u))) % 360`.
  - `altitude_m = geopotential / 9.80665` (label clearly as geopotential height).
  - `relative_humidity_ice` if RH had to be derived from q (record method in attrs).
- Add coordinates for conditional analysis:
  - `window_year` (the labeling year of each sample's seasonal window),
  - `days_since_spring_reversal` and `days_until_fall_reversal` per sample, from
    `vortex_indices.py`: for each year and for levels {10 (fetch just this level's u for
    the index calculation — it is cheap), 70, 100} hPa, compute zonal-mean u at 60°
    lat and find the spring final-reversal date (westerly→easterly, no recovery until
    fall) and fall reversal date (sustained easterly→westerly; use a 5-day persistence
    criterion). Store the full index table at
    `gs://{bucket}/{prefix}/indices/vortex_transitions.parquet`.
- Expected size: ~60 GB uncompressed per hemisphere → **~120 GB total, ~60–70 GB on GCS
  compressed** (zstd level 3; enable byte shuffling). Monthly storage cost ≈ $1.5–2.
- Consolidate zarr metadata (`zarr.consolidate_metadata`) so cold opens are one request.

## Stage 3 — precomputed statistics

Inputs: the two cubes. Outputs (all small; total well under 1 GB):

1. `stats/{hemi}_calendar.zarr` — per (lat, lon, level, window): rolling 14-day windows
   stepped 7 days across the seasonal window, pooled over all 10 years. For each cell:
   speed percentiles from config, circular mean direction and circular concentration
   (resultant-vector method), mean/percentiles of temperature and RH, sample count.
2. `stats/{hemi}_relative.zarr` — same statistics but binned by
   `days_since_spring_reversal` (spring shoulder) and `days_until_fall_reversal` (fall
   shoulder), 14-day bins from −42 to +42 days. This is the product that handles
   interannual transition-timing spread.
3. `stats/{hemi}_roses.zarr` — joint direction×speed histograms (16 × config speed bins)
   per (level, window) for **region aggregates only** (config list of named lat/lon boxes;
   default: Greenland box 59–84°N/288–349°E, Antarctic interior 75–90°S, Antarctic coast
   60–75°S) — not per grid cell.
4. Percentile caveat, encode as attrs: with ~560 samples/bin containing ~10 independent
   synoptic events per year, P5/P95 are usable, deeper tails are not; consumers wanting
   P99 must pool windows.

## Data Contract (for visualization layers and any other consumer)

Everything a consumer needs lives under `gs://{bucket}/era5-polar/v1/`:

```
cube/arctic.zarr, cube/antarctic.zarr        # 6-hourly samples + derived fields
stats/{hemi}_calendar.zarr                   # gridded two-week climatology
stats/{hemi}_relative.zarr                   # transition-relative climatology
stats/{hemi}_roses.zarr                      # regional wind roses
indices/vortex_transitions.parquet           # per-year reversal dates per level
manifest.json                                # machine-readable index of all of the above
```

- `manifest.json` lists every store with its path, dims, coord ranges, variables, units,
  chunking, source-store provenance (attrs + retrieval date), pipeline git commit, and
  config hash. `contract.py` regenerates it at the end of every stage; consumers must
  discover paths from the manifest, never hard-code them.
- All arrays carry CF-style `units` and `long_name` attrs; direction convention and RH
  reference (ice) documented in attrs.
- Access pattern for consumers (read-only service account or bucket-level allUsers-read,
  per user's security preference — default private + SA):

```python
import xarray as xr, gcsfs, json
fs = gcsfs.GCSFileSystem()               # or token="anon" if bucket is public
manifest = json.load(fs.open("gs://BUCKET/era5-polar/v1/manifest.json"))
ds = xr.open_zarr("gs://" + manifest["stores"]["stats_arctic_calendar"]["path"],
                  consolidated=True)
# streams only requested chunks; a full seasonal cycle at one site/level is a few MB
```

- Versioning: schema changes bump `/v1/` → `/v2/`; additive changes update the manifest
  `schema_minor` field. Never mutate published arrays in place except to append.

## Execution order for the agent

1. Scaffold repo, Dockerfile, config; implement `extract.py` + `validate.py`.
2. Run pre-flight verification and the one-week smoke test; report findings (especially
   RH availability and actual store time range) before launching the full job.
3. Submit Stage 1 array job; monitor; run validation.
4. Implement + run Stage 2, then Stage 3; validate each.
5. Generate manifest; write `DATA_CONTRACT.md`; produce a final report with actual
   transfer volumes, wall times, costs, and store sizes vs. the estimates above
   (~11 TB read; ~60–70 GB cube on GCS; <1 GB stats).
6. Do not add any plotting code; expose everything through the contract only.
