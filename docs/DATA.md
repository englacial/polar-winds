# Dataset documentation (era5-polar v1, schema 1.2)

Everything a consumer needs lives under `gs://{bucket}/era5-polar/v1/` and is
discovered through `manifest.json` — never hard-code store paths. This page
documents what the numbers mean and where they stop being trustworthy.

## Scope

| | |
|---|---|
| Source | ERA5 reanalysis via Google ARCO-ERA5 (`gs://gcp-public-data-arco-era5/ar/full_37-1h-0p25deg-chunk-1.zarr-v3`) |
| Years | 2016–2025, full calendar years (`window_year` = calendar year, both hemispheres) |
| Regions | Polar caps: 60–90°N and 60–90°S |
| Grid | 0.5° (2×2 mean-pooled from native 0.25°) |
| Time | 6-hourly (00/06/12/18 UTC) |
| Levels (16) | 1000, 925, 850, 700, 500, 400, 300, 250, 225, 200, 175, 150, 125, 100, 70, 50 hPa (≈0.1–20.5 km) |
| Variables | u, v, temperature, geopotential, specific humidity (+ derived: wind speed/direction, geopotential height, relative humidity, below-surface mask) |

The 2025 time axis ends at the source's `valid_time_stop` (2025-12-31 00:00 at
build time); statistics that include late-2025 months have slightly fewer
samples.

## Stores

| store | contents | notes |
|---|---|---|
| `cube/{hemi}.zarr` | full 6-hourly samples, all variables + derived fields + vortex-relative coords | analysis product; chunked (time≈856, level 1, lat all, lon 90) for point/region time series |
| `stats/{hemi}_calendar.zarr` | rolling 14-day windows stepped 7 days, pooled over all years: speed percentiles (5/25/50/75/95), circular mean direction + concentration, T/RH means, sample count | |
| `stats/{hemi}_relative.zarr` | same statistics binned by days since the spring vortex reversal (14-day bins, −42…+42) | removes interannual transition-timing spread |
| `stats/{hemi}_roses.zarr` | 16-sector × 10-speed-bin histograms for named regions (Greenland box, Antarctic interior/coast), per month and level | |
| `viz/{hemi}_monthly.zarr` | monthly mean_u/v/speed, exact speed_p95, 12-sector × 5-class rose counts per grid cell, below_surface, class edges | browser-optimized, gzip |
| `viz/{hemi}_monthly_by_year.zarr` | per-year monthly mean vectors | client-side year-range averaging |
| `viz/{hemi}_monthly_coarse.zarr` | 2° mean vectors | whole-cap vector-field view |
| `viz/vortex_transitions.json` | per-year transition dates (browser-readable copy of the parquet) | |
| `indices/vortex_transitions.parquet` | per-cycle spring/fall reversal dates at 10/70/100 hPa | |

## Conventions

- **Wind direction** (`wind_dir`, rose sectors): meteorological — the direction
  the wind blows **from**, degrees clockwise from north
  (`(270 − atan2(v, u)·180/π) mod 360`). Rose sector 0 is centered on north;
  12 sectors of 30°.
- **Altitude**: geopotential height `z/g₀` in meters — height above **mean sea
  level**, not above ground. Over the ice sheets the lowest levels are below
  the terrain surface (see quirks).
- **Speed classes** (viz roses/histograms): five fixed ranges with lower edges
  0, 5, 10, 15, 20 m/s; the last class is open-ended. Edges are stored in the
  manifest (`viz.speed_class_edges_mps`) and in each store
  (`speed_class_edges`).
- **Relative humidity**: derived from specific humidity via MetPy
  (`relative_humidity_from_specific_humidity`), i.e. with respect to **water**
  saturation. At stratospheric temperatures, saturation with respect to ice is
  the physically relevant reference; treat RH values as an indicative field
  rather than a precise ice-supersaturation measure. Method recorded in the
  variable attrs.
- **`below_surface`** (level, lat, lon): 1 where the pressure level's
  geopotential height lies below the ERA5 surface height at that grid cell.
  Data at flagged cells is isobaric extrapolation below terrain — display it
  grayed or not at all.

## Vortex transition dates

Definition (per hemisphere-cycle and level; NH cycles are calendar years,
SH cycles run July → June and are labeled by their starting year):

1. Compute daily zonal-mean zonal wind at 60° latitude for the level.
2. Find maximal easterly runs (ū < 0); merge runs separated by westerly
   interludes shorter than **5 days** (persistence).
3. The longest merged run is the summer easterly regime, required to last at
   least **14 days**; otherwise no transition is defined for that cycle/level.
4. **Spring final reversal** = first day of that regime. **Fall onset** =
   first day of the first ≥5-day westerly run after it.

Levels 10, 70, and 100 hPa are computed. **Known limitations:**

- At 60° latitude, **100 hPa essentially never reverses** (the subtropical
  westerlies persist through summer at that level) — 100 hPa rows are NaT.
- 70 hPa reversals are defined in only some Arctic years and no Antarctic
  years; **10 hPa is the robust series** (defined every year, both
  hemispheres).
- Products therefore fall back **100 → 70 → 10 hPa** per cycle, independently
  for spring and fall dates.
- The cubes' `days_since_spring_reversal` / `days_since_fall_onset`
  coordinates are signed days to the **nearest** transition in time (this is
  what makes them correct across the SH year boundary); they are NaN more than
  200 days from any defined transition.
- The final year's cycle can be truncated by the source's end of data.

## Statistical caveats

- Two-week climatology bins hold ~560 samples containing roughly ten
  independent synoptic events per year: **P5/P95 are usable; deeper tails are
  not.** Pool windows if you need P99.
- Viz rose counts are exact sample tallies (uint16; a full month ≈ 1,240
  samples over ten years). The five-class binning limits within-class
  resolution — the stored exact `speed_p95` does not depend on the classes.
- Monthly means for months with zero samples (e.g. beyond the final year's
  data end in the by-year store) are NaN, not zero.

## Known quirks

- **Below-surface extrapolation**: over interior Greenland (surface ≈ 3.2 km)
  and the Antarctic plateau (≈ 4 km), levels up to 700 hPa are below terrain;
  always consult `below_surface`.
- **Cross-platform nondeterminism (cosmetic)**: a handful of samples whose
  wind direction falls exactly on a sector boundary can bin into the adjacent
  sector when the pipeline is rebuilt on a different platform (1-ulp libm
  differences in `atan2`). Measured effect: 8 cells out of ~5×10⁷ differing by
  ±1 count between a local and a Cloud Batch build. Any single published build
  is internally consistent.
- Everything under `viz/` uses gzip compression and Zarr v3 with consolidated
  metadata (browser-decodable); other stores may use default codecs.
