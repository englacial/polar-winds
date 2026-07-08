# Polar Winds

Interactive climatology of polar stratospheric winds for mission planning:
wind speed, direction, temperature, and humidity over Greenland and Antarctica,
built from ERA5 reanalysis (2016–2025, full calendar years, 6-hourly, 16
pressure levels from the surface to ~20.5 km).

**Live viewer:** https://docs.englacial.org/polar-winds/

## How it works

```
ARCO-ERA5 (public Zarr, Google Cloud)
   │  Cloud Batch extraction: both polar caps ≥60°, coarsened to 0.5°
   ▼
raw per-year Zarr  ──►  analysis cubes (+derived fields, vortex indices)
                            │
                            ▼
              precomputed statistics + browser-ready viz stores
                            │
                            ▼
        manifest.json  ◄── the single contract between pipeline and viewer
                            │
                            ▼
     static web viewer (React + D3 + zarrita) — streams only the chunks
     each interaction needs (~0.1–2 MB per action), no backend
```

The two halves never import each other. Any other consumer (notebook, GIS,
Plotly app) can plug into the same manifest; see
[`polar-strato-cache/DATA_CONTRACT.md`](polar-strato-cache/DATA_CONTRACT.md)
and [`docs/DATA.md`](docs/DATA.md) for what the data means.

## Repository layout

```
polar-winds/
├── docs/
│   ├── DATA.md                          # dataset documentation (read this first)
│   ├── 01_pipeline_instructions.md      # original design spec (historical)
│   ├── 02_viz_architecture_and_addendum.md
│   └── design-handoff/                  # UI design reference (historical)
├── polar-strato-cache/                  # data pipeline (Python 3.12+, uv, Cloud Batch)
└── polar-wind-explorer/                 # web viewer (Vite + React + TS + D3 + zarrita)
```

## Run the viewer

```bash
cd polar-wind-explorer
npm ci
npm run prepare-geo        # fetch Natural Earth coastlines into public/geo/
npm run dev                # synthetic-data mode, no configuration needed
```

To run against the real dataset, point it at a manifest:

```bash
export VITE_MANIFEST_URL=https://storage.googleapis.com/ice-infrastructure-era5-polar/era5-polar/v1/manifest.json \
npm run dev
```

See [`polar-wind-explorer/README.md`](polar-wind-explorer/README.md) for the
local-mirror mode and GitHub Pages deployment.

## Reproduce the dataset

> **⚠ Cost warning.** A clean end-to-end run reads ~11 TB from the ARCO-ERA5
> bucket (free only when run in `us-central1`, colocated with the source),
> spends roughly **$10–15 of Spot compute**, and leaves **~1 TB in Cloud
> Storage** (≈$8–15/month at Standard class; this project transitions cold
> objects to Archive class after 30 days of inactivity). Never run the full
> extraction from a laptop — the source chunk layout forces full-globe reads.

```bash
cd polar-strato-cache
uv sync
$EDITOR config/params.yaml                    # set your project_id + bucket
uv run pytest tests/test_smoke.py -s          # pre-flight + 1-week extract (run in us-central1)
gcloud builds submit --config env/cloudbuild.yaml .
./batch/submit_rehearsal.sh <IMAGE>           # one-week end-to-end in the container (~$0.05)
./batch/submit_stage1.sh <IMAGE>              # ~11 TB read, Spot array job
./batch/submit_stage2.sh <IMAGE>              # cubes + vortex indices
./batch/submit_stage3.sh <IMAGE>              # stats + viz products + manifest
PYTHONPATH=src uv run python -m psc.validate
```

Details, measured costs, and hard-won operational notes:
[`polar-strato-cache/README.md`](polar-strato-cache/README.md).

## Data attribution

This project contains modified Copernicus Climate Change Service information
[2016-2025] (ERA5; [DOI: 10.24381/cds.bd0915c6](https://doi.org/10.24381/cds.bd0915c6)). Neither the European Commission nor ECMWF is responsible for any use
of that information. ERA5 data are accessed via Google Research's
[ARCO-ERA5](https://github.com/google-research/arco-era5) analysis-ready
mirror. Coastlines from [Natural Earth](https://www.naturalearthdata.com/).
See [NOTICE](NOTICE).

## License

MIT — see [LICENSE](LICENSE).
