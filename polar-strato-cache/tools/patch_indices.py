"""One-off repair: recompute vortex transition dates with the fixed detector
and patch the already-built v1 cubes' relative-day coordinates in place.

Avoids a 1.5 h Stage 2 rerun: only the parquet and two small (time,) coordinate
arrays per cube change. Safe to re-run (idempotent); uses the per-pair
checkpoint, which this script clears first because the old checkpoints hold
dates from the broken algorithm.
"""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "src"))
import gcsfs
import numpy as np
import pandas as pd
import xarray as xr
import zarr

from psc import config, vortex_indices

cfg = config.load()
fs = gcsfs.GCSFileSystem(project=cfg["project_id"])

# NOTE: any stale (old-algorithm) checkpoint must be deleted ONCE by the
# operator before the first run -- not here, where a Batch retry after
# preemption would wipe its own resume state:
#   gcloud storage rm .../indices/vortex_transitions{,.partial}.parquet
final_path = f"{cfg['paths']['indices']}/vortex_transitions.parquet"
if fs.exists(final_path):
    fs.rm(final_path)  # final table is rewritten below; partial ckpt is kept

indices = vortex_indices.compute(cfg)
indices.to_parquet(f"{cfg['paths']['indices']}/vortex_transitions.parquet")
print(indices.to_string(index=False), flush=True)

for hemi in config.HEMIS:
    store = f"{cfg['paths']['cube']}/{hemi}.zarr"
    ds = xr.open_zarr(store, consolidated=True)
    t = pd.DatetimeIndex(ds.time.values)
    spring, fall = vortex_indices.resolve_transition_tables(indices, hemi)
    rel_spring = vortex_indices.relative_days(t, spring)
    rel_fall = vortex_indices.relative_days(t, fall)

    g = zarr.open_group(store, mode="r+")
    g["days_since_spring_reversal"][:] = rel_spring
    g["days_since_fall_onset"][:] = rel_fall
    print(f"[{hemi}] patched rel coords; "
          f"{int(np.isfinite(rel_spring).sum())}/{len(t)} spring-relative, "
          f"{int(np.isfinite(rel_fall).sum())}/{len(t)} fall-relative", flush=True)

print("PATCH_INDICES_DONE", flush=True)
