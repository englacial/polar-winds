"""Standalone validation: run after any stage. Exits non-zero on failure."""
from __future__ import annotations
import sys

import numpy as np
import xarray as xr

from psc import config


def check_cube(hemi: str, cfg: dict) -> list[str]:
    errs = []
    ds = xr.open_zarr(f"{cfg['paths']['cube']}/{hemi}.zarr", consolidated=True)
    if ds.sizes["time"] == 0:
        errs.append(f"{hemi}: empty cube")
    smax = float(ds["wind_speed"].isel(time=slice(0, 500)).max())
    if not (0 < smax < 150):
        errs.append(f"{hemi}: implausible max speed {smax}")
    # seasonality sanity from the handoff: winter westerlies strong at 100 hPa
    u = ds["u_component_of_wind"].sel(level=100)
    lat60 = 60.0 if hemi == "arctic" else -60.0
    u60 = u.sel(latitude=lat60, method="nearest").mean("longitude")
    months = ds.time.dt.month
    winter = (2,) if hemi == "arctic" else (7,)  # deep-winter month present in windows' margins?
    wsel = np.isin(months.values, winter)
    if wsel.any():
        wmean = float(u60.isel(time=wsel.nonzero()[0]).mean())
        if wmean < 5:
            errs.append(f"{hemi}: winter 100 hPa u60 mean {wmean:.1f} m/s -- expected strong westerly")
    return errs


def main() -> None:
    cfg = config.load()
    errs = []
    for hemi in config.HEMIS:
        try:
            errs += check_cube(hemi, cfg)
        except FileNotFoundError:
            errs.append(f"{hemi}: cube missing")
    if errs:
        print("VALIDATION FAILED:\n  " + "\n  ".join(errs))
        sys.exit(1)
    print("validation OK")


if __name__ == "__main__":
    main()
