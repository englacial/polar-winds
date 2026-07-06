"""Stage 2: consolidate year pieces into per-hemisphere sample cubes.

- Trim to the seasonal window (Antarctic window spans the year boundary; labeled
  by starting year).
- Rechunk for interactive reads: long time, single level, spatial tiles.
- Add derived fields (speed, meteorological direction, geopotential height,
  RH w.r.t. ice if derived, below-surface mask) and vortex-relative coordinates.
"""
from __future__ import annotations
import json

import gcsfs
import numpy as np
import pandas as pd
import xarray as xr

from psc import config
from psc.config import G0

CUBE_CHUNKS = {"time": 856, "level": 1, "latitude": -1, "longitude": 90}  # ~one window per chunk (docs A)


def _window_mask(times: pd.DatetimeIndex, cap: dict, years: list[int]):
    """Boolean mask + window_year labels for the hemisphere's seasonal window."""
    mask = np.zeros(len(times), bool)
    wyear = np.full(len(times), -1, np.int32)
    for y in years:
        start = pd.Timestamp(f"{y}-{cap['window_start']}")
        end = pd.Timestamp(f"{y}-{cap['window_end']}")
        if end < start:  # spans year boundary (antarctic)
            end = pd.Timestamp(f"{y + 1}-{cap['window_end']}")
        m = (times >= start) & (times <= end + pd.Timedelta(hours=23))
        mask |= m
        wyear[m] = y
    return mask, wyear


def _derive_rh_ice(ds: xr.Dataset) -> xr.DataArray:
    from metpy.calc import relative_humidity_from_specific_humidity
    from metpy.units import units
    p = ds.level * units.hPa
    t = ds.temperature * units.kelvin
    q = ds.specific_humidity * units("kg/kg")
    rh = relative_humidity_from_specific_humidity(p, t, q).metpy.dequantify() * 100.0
    rh.attrs.update(long_name="relative humidity (derived from q; note: MetPy uses "
                              "saturation over water -- see attrs on scaling to ice)",
                    units="%", derivation="metpy relative_humidity_from_specific_humidity")
    return rh


def _met_direction(u: xr.DataArray, v: xr.DataArray) -> xr.DataArray:
    d = (270.0 - np.degrees(np.arctan2(v, u))) % 360.0
    d.attrs.update(long_name="wind direction (blowing FROM)", units="degrees",
                   convention="meteorological; 0=N, clockwise")
    return d


def _surface_height(cfg, sample_time, latitude, longitude) -> xr.DataArray | None:
    """Terrain height on the cube grid, or None if the source lacks it."""
    src = xr.open_zarr(cfg["source_store"], chunks=None,
                       storage_options=dict(token="anon"))
    if "geopotential_at_surface" not in src:
        return None
    zs_var = src["geopotential_at_surface"]
    if "time" in zs_var.dims:
        # static field, but ARCO carries a time axis AND leaves it NaN for
        # the early decades -- sample it at a timestep we know is populated
        zs_var = zs_var.sel(time=sample_time, method="nearest").drop_vars("time")
    zs = zs_var / G0
    if bool(np.isnan(zs).all()):
        raise ValueError("geopotential_at_surface is all-NaN at sampled time")
    zs = zs.sel(latitude=latitude, longitude=longitude, method="nearest")
    # nearest-sel keeps the SOURCE grid labels (0.25 deg) while the cube has
    # mean-pooled 0.5 deg coords; without overriding them the comparison
    # reindexes on non-matching floats and silently yields all-NaN
    zs = zs.assign_coords(latitude=latitude, longitude=longitude)
    zs.attrs.clear()
    return zs


def build_hemisphere(hemi: str, cfg: dict, indices: pd.DataFrame) -> None:
    """Build the cube one window-year at a time.

    Rechunking ten lazily-concatenated years in a single dask graph is a full
    shuffle that OOMs even 128 GB machines; loading one seasonal window
    (~12 GB across all variables) eagerly and appending along time bounds
    memory by construction, and matches the docs' intended chunking of one
    window per time chunk.
    """
    cap = cfg["caps"][hemi]
    years = sorted({int(y) for y in cfg["years"]})
    from psc.vortex_indices import resolve_transition_tables
    spring, fall = resolve_transition_tables(indices, hemi)

    out = f"{cfg['paths']['cube']}/{hemi}.zarr"
    sidecar = f"{out}/_windows.json"
    fs = gcsfs.GCSFileSystem(project=cfg["project_id"])

    # per-window resume: Spot preemption must not restart a multi-hour cube
    # build. The sidecar records appended window-years + cumulative length;
    # any mismatch with the store falls back to a full rebuild.
    done_years: list[int] = []
    total_steps = 0
    wrote_any = False
    if fs.exists(sidecar):
        try:
            meta = json.loads(fs.cat(sidecar))
            n_store = xr.open_zarr(out, consolidated=False).sizes["time"]
            if n_store == int(meta.get("n_time", -1)):
                done_years = [int(v) for v in meta.get("years", [])]
                total_steps = n_store
                wrote_any = bool(done_years)
                print(f"[{hemi}] resuming cube with {len(done_years)} windows "
                      f"({total_steps} steps) already appended", flush=True)
            else:
                print(f"[{hemi}] cube has {n_store} steps but sidecar says "
                      f"{meta.get('n_time')}; rebuilding hemisphere", flush=True)
        except Exception as e:
            print(f"[{hemi}] unreadable cube/sidecar ({e}); rebuilding", flush=True)
    if set(years) <= set(done_years):
        print(f"[{hemi}] cube already complete; skipping", flush=True)
        _consolidate(out)
        return

    # a window spanning the year boundary needs the following year's raw store
    spans = pd.Timestamp(f"2001-{cap['window_end']}") < pd.Timestamp(f"2001-{cap['window_start']}")
    for y in years:
        if y in done_years:
            continue
        pieces = []
        for yy in sorted({y} if not spans else {y, y + 1}):
            try:
                pieces.append(xr.open_zarr(
                    f"{cfg['paths']['raw']}/{hemi}/year={yy}.zarr",
                    consolidated=False))
            except FileNotFoundError:
                if yy == y:
                    raise
        ds = xr.concat(pieces, dim="time").sortby("time")
        times = pd.DatetimeIndex(ds.time.values)
        mask, wyear = _window_mask(times, cap, [y])
        if not mask.any():
            print(f"[{hemi}] window {y}: no samples; skipping", flush=True)
            continue
        ds = ds.isel(time=mask.nonzero()[0]).load().drop_encoding()
        ds = ds.assign_coords(window_year=("time", wyear[mask]))

        u, v = ds["u_component_of_wind"], ds["v_component_of_wind"]
        ds["wind_speed"] = np.hypot(u, v)
        ds["wind_speed"].attrs.update(long_name="wind speed", units="m s-1")
        ds["wind_dir"] = _met_direction(u, v)
        ds["z_height"] = ds["geopotential"] / G0
        ds["z_height"].attrs.update(long_name="geopotential height", units="m")
        if "relative_humidity" not in ds and "specific_humidity" in ds:
            # slab-wise: MetPy upcasts to float64 internally, and a full-year
            # window would put its temporaries near the machine's memory limit
            nt = ds.sizes["time"]
            step = max(1, -(-nt // 4))
            parts = [_derive_rh_ice(ds.isel(time=slice(i, i + step)))
                     for i in range(0, nt, step)]
            rh = xr.concat(parts, dim="time")
            rh.attrs = parts[0].attrs
            ds["relative_humidity"] = rh

        if not wrote_any:  # time-invariant terrain mask: first window only
            zs = _surface_height(cfg, ds.time.values[0], ds.latitude, ds.longitude)
            if zs is not None:
                ds["below_surface"] = (
                    ds["z_height"].isel(time=0, drop=True) < zs).astype("i1")
                ds["below_surface"].attrs["long_name"] = \
                    "level is below terrain (extrapolated data)"

        # vortex-relative day coordinates: nearest transition in time (window-
        # year keying is wrong for antarctic July-start cycles)
        from psc.vortex_indices import relative_days
        t = pd.DatetimeIndex(ds.time.values)
        ds = ds.assign_coords(
            days_since_spring_reversal=("time", relative_days(t, spring)),
            days_since_fall_onset=("time", relative_days(t, fall)),
        )

        chunks = {k: c for k, c in CUBE_CHUNKS.items() if k in ds.dims}
        chunks["time"] = min(CUBE_CHUNKS["time"], ds.sizes["time"])
        ds = ds.chunk(chunks)
        if not wrote_any:
            ds.to_zarr(out, mode="w", consolidated=False)
        else:
            # full-year appends span zarr chunk boundaries mid-window; let
            # xarray realign the write chunks instead of refusing the append
            ds.to_zarr(out, mode="a", append_dim="time", consolidated=False,
                       align_chunks=True)
        wrote_any = True
        done_years.append(y)
        total_steps += ds.sizes["time"]
        with fs.open(sidecar, "w") as f:
            json.dump({"years": done_years, "n_time": total_steps}, f)
        print(f"[{hemi}] window {y}: appended {ds.sizes['time']} steps", flush=True)

    _consolidate(out)
    print(f"wrote {out}", flush=True)


def _consolidate(out: str) -> None:
    import zarr
    from zarr.storage import FsspecStore
    zarr.consolidate_metadata(FsspecStore.from_url(out))


def main() -> None:
    cfg = config.load()
    from psc import vortex_indices
    idx_path = f"{cfg['paths']['indices']}/vortex_transitions.parquet"
    try:
        indices = pd.read_parquet(idx_path)
    except FileNotFoundError:
        indices = vortex_indices.compute(cfg)
        indices.to_parquet(idx_path)
    for hemi in config.HEMIS:
        build_hemisphere(hemi, cfg, indices)


if __name__ == "__main__":
    main()
