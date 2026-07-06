# polar-strato-cache

ERA5 polar wind extraction + caching pipeline. Produces versioned,
analysis-ready Zarr stores on GCS consumed by any visualization layer through
`manifest.json` (the Data Contract). No plotting code lives in this repo, by
design.

Dataset semantics: [`../docs/DATA.md`](../docs/DATA.md). Contract:
[`DATA_CONTRACT.md`](DATA_CONTRACT.md).

> **⚠ Cost warning.** Stage 1 reads ~11 TB (logical) from the public
> ARCO-ERA5 bucket. Intra-region reads are free — **run everything in
> `us-central1`** — but the Spot compute is ~$10–15 for a clean end-to-end
> run and the outputs occupy up to ~1 TB of Cloud Storage. Never run the full
> extraction outside us-central1 or from a laptop.

## Reproduce from a clean GCP project

```bash
# 0. prerequisites: gcloud auth (incl. application-default), a us-central1
#    bucket, an Artifact Registry docker repo, Batch + Cloud Build APIs enabled
uv sync
$EDITOR config/params.yaml                   # set project_id + bucket

# 1. pre-flight + smoke test (metadata checks + 1-week extract; us-central1)
uv run pytest tests/test_smoke.py -s

# 2. build + push the image
gcloud builds submit --config env/cloudbuild.yaml .

# 3. rehearse: the same one-week build end-to-end inside the container on
#    Batch (validates image, entrypoint, IAM, all three stages; ~$0.05).
#    Writes under era5-polar/preview — never touches /v1/.
./batch/submit_rehearsal.sh $REGION-docker.pkg.dev/$PROJECT/psc/psc:latest

# 4. the real run (each stage idempotent; extraction and indices resumable)
./batch/submit_stage1.sh <IMAGE>             # array job, one task/year, Spot
./batch/submit_stage2.sh <IMAGE>             # cubes + vortex indices
./batch/submit_stage3.sh <IMAGE>             # stats + viz products + manifest
PYTHONPATH=src uv run python -m psc.validate

# 5. publish the viewer-required artifacts (public read + CORS)
gcloud storage buckets update gs://$BUCKET --cors-file=env/cors.json
```

## Layout

`src/psc/extract.py` Stage 1 (per-year worker) · `build_cube.py` Stage 2 ·
`vortex_indices.py` transition dates · `compute_stats.py` Stage 3a analysis
stats · `build_viz.py` Stage 3b browser products · `contract.py` manifest ·
`validate.py` checks · `tools/preview_build.py` one-week test harness ·
`tools/patch_indices.py` in-place transition/relative-coordinate repair.

## Measured costs and sizes (2016–2025 build)

| item | measured |
|---|---|
| Stage 1 logical read | ~11.2 TB (free intra-region) |
| Stage 1 wall time | ~3.2 h at a 4-VM Spot quota (10 tasks queued) |
| Stage 1 compute | ≈$4 (Spot n2-standard-8) |
| raw year stores | 325 GB |
| analysis cubes | 382 GB for the seasonal-window build; full-year build ≈1.7× that (in progress at time of writing) |
| stats stores | ~2 GB |
| viz stores | ~1.6 GB |
| end-to-end compute incl. reruns | ~$10–15 |
| storage | ≈$8–15/month Standard; lifecycle rule moves cold objects to Archive after 30 days |

## Operational notes (learned the hard way)

- **Spot preemption is routine; checkpointing is the design.** Extraction
  checkpoints per committed batch (`_progress.json`, `_complete.json`, with a
  store-length integrity check on resume); vortex indices checkpoint per
  hemisphere-year pair. **Known gap:** the Stage 2 cube build restarts a
  hemisphere from scratch on retry.
- **Quota, not parallelism, sets Stage 1 wall time.** A default us-central1
  Spot CPU quota of ~32 vCPUs runs 4 of the 10 year-tasks at a time; Batch
  queues the rest.
- **Batch container args are not shell-expanded.** `$BATCH_TASK_INDEX` never
  reaches `argv`; workers read the `BATCH_TASK_INDEX` env var instead.
- **`PYTHONUNBUFFERED=1`** is set in the image — without it, worker prints
  appear in Cloud Logging only at process exit.
- **Memory sizing.** Stage 1 loads one global batch (~9 GB) per 28 timesteps
  (32 GB machines fine). Stage 2 loads one full window-year eagerly (~24 GB)
  and computes MetPy RH in four time slabs to bound float64 temporaries
  (128 GB high-mem machine). Monolithic dask rechunk graphs OOM even 128 GB —
  the per-window append structure is deliberate.
- **Never fight the source chunk layout** (time=1, full globe, all levels):
  batch in time, take both polar caps per read, no spatial pre-filtering.
- Everything under `viz/` uses gzip (never blosc) + Zarr v3 consolidated
  metadata; browsers depend on this.
- Consumers discover paths only via `manifest.json`. Breaking schema changes
  bump `/v1/` → `/v2/`; never mutate published arrays in place (the one
  sanctioned exception: `tools/patch_indices.py` rewrites the two small
  vortex-relative coordinate arrays).
