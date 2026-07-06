"""Stage 1 worker: extract one calendar year from ARCO-ERA5 into per-hemisphere Zarr.

Design constraints (see docs/01_pipeline_instructions.md):
- Source chunks are {time:1, lat:721, lon:1440, level:37}: every timestep read pulls
  the full globe and all 37 levels, so we extract BOTH polar caps in one pass and
  batch timesteps to bound memory. Stage 1 keeps full calendar years; seasonal window
  trimming happens in Stage 2 so windows can change without re-extracting.
- Resumable: _progress.json checkpoint after each committed batch; _complete.json
  marks a finished year and makes reruns no-ops (safe under Spot preemption).
"""
from __future__ import annotations
import argparse
import json
import os

import gcsfs
import numpy as np
import pandas as pd
import xarray as xr

from psc import config

CHECK_WIND_MAX = 150.0  # m/s physical plausibility bound


def _fs(cfg) -> gcsfs.GCSFileSystem:
    return gcsfs.GCSFileSystem(project=cfg["project_id"])


def open_source(cfg) -> xr.Dataset:
    ds = xr.open_zarr(cfg["source_store"], chunks=None,
                      storage_options=dict(token="anon"))
    return ds.sel(time=slice(ds.attrs["valid_time_start"], ds.attrs["valid_time_stop"]))


def resolve_variables(ds: xr.Dataset, cfg) -> tuple[list[str], bool]:
    """Return (variables to extract, rh_needs_derivation)."""
    want = list(cfg["variables"])
    if "relative_humidity" in ds.data_vars:
        return want, False
    want = [v for v in want if v != "relative_humidity"] + [cfg["humidity_fallback"]]
    if cfg["humidity_fallback"] not in ds.data_vars:
        raise KeyError(f"Neither relative_humidity nor {cfg['humidity_fallback']} in source")
    return want, True


def _cap_slice(ds: xr.Dataset, lat_min: float, lat_max: float) -> xr.Dataset:
    lat = ds.latitude
    descending = bool(lat[0] > lat[-1])
    sl = slice(lat_max, lat_min) if descending else slice(lat_min, lat_max)
    return ds.sel(latitude=sl)


def _coarsen(ds: xr.Dataset, factor: int) -> xr.Dataset:
    if factor <= 1:
        return ds
    return ds.coarsen(latitude=factor, longitude=factor, boundary="trim").mean()


def _year_times(ds: xr.Dataset, year: int, step_h: int) -> pd.DatetimeIndex:
    times = pd.DatetimeIndex(ds.time.values)
    times = times[(times.year == year) & (times.hour % step_h == 0) & (times.minute == 0)]
    return times


def _store(cfg, hemi: str, year: int) -> str:
    return f"{cfg['paths']['raw']}/{hemi}/year={year}.zarr"


def _sidecar(cfg, hemi: str, year: int, name: str) -> str:
    return f"{cfg['paths']['raw']}/{hemi}/year={year}.zarr/{name}"


def _read_json(fs, path):
    try:
        with fs.open(path) as f:
            return json.load(f)
    except FileNotFoundError:
        return None


def _write_json(fs, path, obj):
    with fs.open(path, "w") as f:
        json.dump(obj, f, default=str)


def validate_batch(ds: xr.Dataset) -> None:
    u, v = ds["u_component_of_wind"], ds["v_component_of_wind"]
    if bool(u.isnull().all()) or bool(v.isnull().all()):
        raise ValueError("all-NaN wind slab in batch")
    m = float(np.sqrt(u**2 + v**2).max())
    if m > CHECK_WIND_MAX:
        raise ValueError(f"implausible wind speed {m:.1f} m/s")


def _resume_index(fs, cfg, hemi: str, year: int, times) -> int:
    """Index of the first uncommitted timestep for this hemisphere's store."""
    if _read_json(fs, _sidecar(cfg, hemi, year, "_complete.json")):
        print(f"[{hemi} {year}] already complete; skipping")
        return len(times)
    store = _store(cfg, hemi, year)
    prog = _read_json(fs, _sidecar(cfg, hemi, year, "_progress.json"))
    if not prog:
        return 0
    # a kill mid-append can extend the array without updating the checkpoint;
    # a mismatched store cannot be trimmed, so rebuild it from scratch
    try:
        n_store = xr.open_zarr(store, consolidated=False).sizes["time"]
    except Exception:
        n_store = -1
    if n_store != prog["n_committed"]:
        print(f"[{hemi} {year}] store has {n_store} steps but checkpoint "
              f"says {prog['n_committed']}; rebuilding year from scratch")
        fs.rm(store, recursive=True)
        return 0
    done = pd.Timestamp(prog["last_time"])
    start = int(np.searchsorted(times, done) + 1)
    if start < 1 or start > len(times) or times[start - 1] != done:
        # checkpointed timestamp no longer in the index (time_step_hours or
        # source axis changed): resuming would silently skip a step
        print(f"[{hemi} {year}] checkpoint time {done} not in current time "
              f"index; rebuilding year from scratch")
        fs.rm(store, recursive=True)
        return 0
    print(f"[{hemi} {year}] resuming at index {start}/{len(times)}")
    return start


def extract_year(year: int, cfg: dict) -> None:
    fs = _fs(cfg)
    src = open_source(cfg)
    variables, _ = resolve_variables(src, cfg)
    src = src[variables].sel(level=cfg["levels_hpa"])
    times = _year_times(src, year, cfg["time_step_hours"])
    if len(times) == 0:
        raise ValueError(f"no source timesteps for {year}; check years vs valid_time_stop")

    factor = 1 if cfg["keep_native_resolution"] else int(cfg["coarsen_factor"])
    nb = int(cfg["extract_batch_timesteps"])

    starts = {hemi: _resume_index(fs, cfg, hemi, year, times) for hemi in config.HEMIS}
    first = min(starts.values())

    # one global load per batch serves BOTH polar caps (the source chunks span
    # the full globe anyway; loading per-hemisphere would read everything twice)
    for i in range(first, len(times), nb):
        if all(starts[h] >= i + nb for h in config.HEMIS):
            continue
        batch_t = times[i:i + nb]
        glob = src.sel(time=batch_t).load()
        for hemi in config.HEMIS:
            if starts[hemi] >= i + len(batch_t):
                continue
            # a hemisphere resuming mid-batch appends only its missing tail
            skip = max(0, starts[hemi] - i)
            hemi_t = batch_t[skip:]
            cap = cfg["caps"][hemi]
            batch = _cap_slice(glob.sel(time=hemi_t), cap["lat_min"], cap["lat_max"])
            batch = _coarsen(batch, factor)
            # source encoding carries a zarr-v2 Blosc compressor the v3 write API
            # rejects; drop it so to_zarr picks fresh v3-native defaults
            batch = batch.drop_encoding()
            validate_batch(batch)
            batch = batch.chunk({"time": len(hemi_t), "level": -1,
                                 "latitude": -1, "longitude": -1})
            store = _store(cfg, hemi, year)
            n_done = i + skip
            if n_done == 0:
                batch.to_zarr(store, mode="w", consolidated=False)
            else:
                # align_chunks: resume after an extract_batch_timesteps config
                # change can land appends off the store's chunk grid
                batch.to_zarr(store, mode="a", append_dim="time",
                              consolidated=False, align_chunks=True)
            _write_json(fs, _sidecar(cfg, hemi, year, "_progress.json"),
                        {"last_time": str(hemi_t[-1]),
                         "n_committed": n_done + len(hemi_t)})
            print(f"[{hemi} {year}] committed {n_done + len(hemi_t)}/{len(times)}")
        del glob

    for hemi in config.HEMIS:
        if _read_json(fs, _sidecar(cfg, hemi, year, "_complete.json")):
            continue
        store = _store(cfg, hemi, year)
        out = xr.open_zarr(store, consolidated=False)
        assert out.sizes["time"] == len(times), "incomplete time axis"
        sample = float(out["u_component_of_wind"].isel(time=0).sum())
        _write_json(fs, _sidecar(cfg, hemi, year, "_complete.json"),
                    {"n_time": len(times), "checksum_u_t0_sum": sample,
                     "levels": cfg["levels_hpa"], "coarsen_factor": factor})
        print(f"[{hemi} {year}] complete")


def main() -> None:
    ap = argparse.ArgumentParser()
    g = ap.add_mutually_exclusive_group()
    g.add_argument("--year", type=int)
    g.add_argument("--year-index", type=int, help="index into config years (Batch task index)")
    args = ap.parse_args()
    cfg = config.load()
    if args.year is not None:
        year = args.year
    else:
        # Batch passes container args verbatim (no shell), so $BATCH_TASK_INDEX
        # can't be expanded there -- read the env var Batch sets instead
        idx = args.year_index if args.year_index is not None \
            else int(os.environ["BATCH_TASK_INDEX"])
        year = cfg["years"][idx]
    extract_year(year, cfg)


if __name__ == "__main__":
    main()
