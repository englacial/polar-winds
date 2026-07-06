"""Stage 3a: analysis statistics stores (calendar-window, transition-relative, roses).

Small outputs; consumed by scientists via xarray. Browser-facing products are
built separately in build_viz.py.
"""
from __future__ import annotations
import numpy as np
import pandas as pd
import xarray as xr

from psc import config


def _circular(dir_deg: xr.DataArray, dim: str) -> tuple[xr.DataArray, xr.DataArray]:
    rad = np.deg2rad(dir_deg)
    s, c = np.sin(rad).mean(dim), np.cos(rad).mean(dim)
    mean = (np.rad2deg(np.arctan2(s, c))) % 360.0
    conc = np.hypot(s, c)  # resultant length in [0,1]
    return mean, conc


def _window_stats(ds: xr.Dataset, sel: xr.DataArray, cfg: dict) -> xr.Dataset:
    """Stats over boolean time selection `sel`."""
    sub = ds.isel(time=sel.values.nonzero()[0])
    q = sub["wind_speed"].quantile([p / 100 for p in cfg["stats"]["percentiles"]], dim="time")
    dmean, dconc = _circular(sub["wind_dir"], "time")
    out = xr.Dataset({
        "speed_q": q.rename(quantile="pct").assign_coords(
            pct=cfg["stats"]["percentiles"]),
        "dir_mean": dmean, "dir_concentration": dconc,
        "t_mean": sub["temperature"].mean("time"),
        "rh_mean": sub["relative_humidity"].mean("time")
        if "relative_humidity" in sub else xr.zeros_like(dmean) * np.nan,
        "n": xr.DataArray(int(sub.sizes["time"])),
    })
    return out


def calendar_windows(hemi: str, ds: xr.Dataset, cfg: dict) -> xr.Dataset:
    step = cfg["stats"]["window_step_days"]
    width = cfg["stats"]["window_days"]
    doy = xr.DataArray(pd.DatetimeIndex(ds.time.values).dayofyear, dims="time")
    cap = cfg["caps"][hemi]
    d0 = pd.Timestamp(f"2001-{cap['window_start']}").dayofyear
    d1 = pd.Timestamp(f"2001-{cap['window_end']}").dayofyear
    centers = (np.arange(d0, d0 + (d1 - d0) % 365 + 1, step) - 1) % 365 + 1
    pieces = []
    for c in centers:
        dd = (doy - c + 182) % 365 - 182  # signed day distance on the circle
        sel = abs(dd) <= width / 2
        # eager per-window compute: evaluating all windows in one graph at
        # write time holds the whole cube's working set and OOMs
        pieces.append(_window_stats(ds, sel, cfg).compute()
                      .expand_dims(window_doy=[int(c)]))
    return xr.concat(pieces, dim="window_doy")


def relative_windows(ds: xr.Dataset, coord: str, cfg: dict) -> xr.Dataset | None:
    width = cfg["stats"]["window_days"]
    centers = np.arange(-42, 43, width)
    rel = ds[coord]
    pieces = []
    for c in centers:
        sel = (abs(rel - c) <= width / 2).fillna(False)
        if int(sel.sum()) == 0:
            continue
        pieces.append(_window_stats(ds, sel, cfg).compute()
                      .expand_dims(rel_day=[int(c)]))
    if not pieces:
        # a hemisphere can lack defined reversals at the index level entirely
        return None
    return xr.concat(pieces, dim="rel_day")


def regional_roses(hemi: str, ds: xr.Dataset, cfg: dict) -> xr.Dataset:
    rcfg = cfg["stats"]["rose_regions"]
    edges = np.array(cfg["stats"].get("rose_speed_edges",
                     [0, 5, 10, 15, 20, 25, 30, 40, 50, 70, 100]))
    nsec = 16
    months = xr.DataArray(pd.DatetimeIndex(ds.time.values).month, dims="time")
    out = {}
    for name, box in rcfg.items():
        if (hemi == "arctic") != (box["lat_min"] >= 0):
            continue
        sub = ds[["wind_dir", "wind_speed"]].where(
            (ds.latitude >= box["lat_min"]) & (ds.latitude <= box["lat_max"]) &
            (ds.longitude >= box["lon_min"]) & (ds.longitude <= box["lon_max"]),
            drop=True)
        nlev = sub.sizes["level"]
        ncls = len(edges) - 1
        hist = np.zeros((12, nlev, nsec, ncls), np.int64)
        months_np = months.values
        # stream one level at a time; loading the full region box at once
        # (all levels x full time) is tens of GB for the Antarctic regions
        for li in range(nlev):
            wd = sub["wind_dir"].isel(level=li).values
            ws = sub["wind_speed"].isel(level=li).values
            sec = np.floor(((wd + 360 / nsec / 2) % 360) / (360 / nsec))
            k = np.clip(np.digitize(ws, edges) - 1, 0, ncls - 1)
            valid = np.isfinite(ws) & np.isfinite(wd)
            for m in range(12):
                tsel = months_np == m + 1
                if not tsel.any():
                    continue
                v = valid[tsel]
                flat = (sec[tsel][v] * ncls + k[tsel][v]).astype(np.int64)
                hist[m, li] += np.bincount(
                    flat, minlength=nsec * ncls).reshape(nsec, ncls)
        out[name] = xr.DataArray(hist, dims=("month", "level", "sector", "speed_bin"),
                                 coords={"month": np.arange(1, 13),
                                         "level": sub.level,
                                         "sector": np.arange(nsec),
                                         "speed_bin_left": ("speed_bin", edges[:-1])})
    return xr.Dataset(out)


def main() -> None:
    cfg = config.load()
    enc = {"compressors": None}
    for hemi in config.HEMIS:
        ds = xr.open_zarr(f"{cfg['paths']['cube']}/{hemi}.zarr", consolidated=True)
        cal = calendar_windows(hemi, ds, cfg)
        cal.attrs["note"] = ("rolling 14-day windows pooled over all years; "
                             "P5/P95 usable, deeper tails require pooling windows")
        cal.to_zarr(f"{cfg['paths']['stats']}/{hemi}_calendar.zarr", mode="w",
                    consolidated=True)
        rel = relative_windows(ds, "days_since_spring_reversal", cfg)
        if rel is None:
            print(f"[{hemi}] relative store skipped: no reversal-relative samples",
                  flush=True)
        else:
            rel.to_zarr(f"{cfg['paths']['stats']}/{hemi}_relative.zarr", mode="w",
                        consolidated=True)
        roses = regional_roses(hemi, ds, cfg)
        roses.to_zarr(f"{cfg['paths']['stats']}/{hemi}_roses.zarr", mode="w",
                      consolidated=True)
        print(f"stats written for {hemi}")


if __name__ == "__main__":
    main()
