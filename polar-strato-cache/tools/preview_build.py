"""One-week preview build for the dashboard: NOT part of the production pipeline.

Extracts Oct 1-7 2016 (a week inside BOTH seasonal windows), stubs the vortex
indices (they need full seasons), then runs build_cube + build_viz + contract.
Overrides config in-process: outputs go under era5-polar/preview, never /v1.
Runnable from anywhere with GCS write access; reads ~22 GB from the ARCO store,
so expect it to be network-bound outside us-central1.
"""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "src"))
import pandas as pd

from psc import config

PREVIEW_PREFIX = "era5-polar/preview"
_orig_load = config.load


def _preview_load() -> dict:
    cfg = _orig_load()
    cfg["output_prefix"] = PREVIEW_PREFIX
    cfg["years"] = [2016]
    cfg["extract_batch_timesteps"] = 7  # one commit per ~5 GB read: visible progress
    p = f"gs://{cfg['bucket']}/{PREVIEW_PREFIX}"
    cfg["paths"] = {
        "raw": f"{p}/raw", "cube": f"{p}/cube", "stats": f"{p}/stats",
        "viz": f"{p}/viz", "indices": f"{p}/indices",
        "manifest": f"{p}/manifest.json",
    }
    return cfg


config.load = _preview_load  # all pipeline modules see the preview config

from psc import build_cube, build_viz, contract, extract  # noqa: E402

cfg = config.load()
_orig_times = extract._year_times


def _week(ds, year, step):
    t = _orig_times(ds, year, step)
    return t[(t >= pd.Timestamp("2016-10-01")) & (t < pd.Timestamp("2016-10-08"))]


extract._year_times = _week

print("== stage 1: one-week extract ==", flush=True)
extract.extract_year(2016, cfg)

print("== stage 2: cube (stubbed vortex indices) ==", flush=True)
idx_path = f"{cfg['paths']['indices']}/vortex_transitions.parquet"
rows = [{"hemisphere": h, "window_year": 2016, "level_hpa": lev,
         "spring_final": pd.NaT, "fall_onset": pd.NaT}
        for h in config.HEMIS for lev in (10, 70, 100)]
pd.DataFrame(rows).to_parquet(idx_path)
indices = pd.read_parquet(idx_path)
for hemi in config.HEMIS:
    build_cube.build_hemisphere(hemi, cfg, indices)

print("== stage 3: viz products + manifest ==", flush=True)
build_viz.main()
contract.main()
print("PREVIEW_BUILD_DONE", flush=True)
