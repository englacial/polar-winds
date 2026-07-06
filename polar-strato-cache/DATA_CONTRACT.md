# Data Contract (era5-polar, schema 1.2)

All consumers read `gs://{bucket}/era5-polar/v1/manifest.json` first and
discover store paths from it — never hard-code them. Direct HTTPS form of any
path: `https://storage.googleapis.com/{path}`.

Schema 1.2 (2026-07): full-year coverage — the seasonal windows are the whole
calendar year and `window_year` equals the calendar year in **both**
hemispheres. (1.0/1.1 covered Apr–Oct Arctic and Oct–Apr Antarctic only.)

## Manifest fields

| field | contents |
|---|---|
| `schema`, `schema_major`, `schema_minor` | `era5-polar`, 1, 2 |
| `generated`, `pipeline_commit`, `source` | provenance (source store attrs incl. `valid_time_stop`) |
| `conventions` | direction/altitude/RH conventions (see docs/DATA.md) |
| `stations` | named default sites per region (lat/lon), shared by all consumers |
| `years` | the year list the stores cover (index basis for `by_year` stores) |
| `viz.sectors` | rose direction sectors (12) |
| `viz.speed_classes`, `viz.speed_class_edges_mps` | 5 fixed classes; lower edges `[0,5,10,15,20]`, last open-ended |
| `stores` | key → `{path, dims, variables, coords}` (or `{path, status:"missing"}`) |

## Stores (per hemisphere `arctic|antarctic`)

| key | contents | intended reader |
|---|---|---|
| `cube_{hemi}` | 6-hourly samples, 16 levels, 0.5°, derived speed/dir/height/RH, below-surface mask, vortex-relative coords | scientists (xarray) |
| `stats_{hemi}_calendar` | rolling 14-day climatology: speed percentiles, circular direction stats, T/RH means, n | analysis |
| `stats_{hemi}_relative` | same statistics binned by days since spring reversal (−42…+42) | shoulder-season analysis |
| `stats_{hemi}_roses` | 16-sector × 10-speed-bin histograms for named regions | analysis |
| `viz_{hemi}_monthly` | monthly mean_u/v/speed, exact speed_p95, 12×5 rose counts per cell, below_surface, speed_class_edges | browser |
| `viz_{hemi}_monthly_by_year` | per-year monthly mean vectors (client-side year-range averaging) | browser |
| `viz_{hemi}_monthly_coarse` | 2° mean vectors for the full-field view | browser |
| `viz_vortex_transitions` | JSON (not Zarr): per-cycle spring/fall reversal dates at 10/70/100 hPa | browser |
| `indices/vortex_transitions.parquet` | same, parquet | analysis |

## Rules

- Everything under `viz/` uses **gzip** (never blosc) and Zarr v3 with
  consolidated metadata; chunk layouts stay aligned to the viewer's read
  patterns (rose: one month+level slab; means: level-full cell tiles).
- Wind direction is meteorological (blowing FROM, 0=N, clockwise); altitudes
  are geopotential height above MSL; monthly values for absent months are NaN,
  never zero. Full semantics: [`../docs/DATA.md`](../docs/DATA.md).
- Versioning: breaking changes bump the prefix (`/v1/` → `/v2/`); additive
  changes bump `schema_minor`. Published arrays are never mutated in place
  (sanctioned exception: `tools/patch_indices.py` may rewrite the two small
  vortex-relative coordinate arrays in the cubes).
