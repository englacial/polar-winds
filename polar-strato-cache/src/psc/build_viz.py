"""Stage 3b: browser-facing viz products (see docs/02 Part A3/A4).

Outputs under viz/ (gzip codec, zarr v3, consolidated, small aligned chunks):
  {hemi}_monthly.zarr          mean_u/mean_v/mean_speed/speed_p95 (month,level,lat,lon)
                               + rose counts (…,sector,speed_class) binned by the
                               fixed speed_class_edges_mps ranges from config
  {hemi}_monthly_by_year.zarr  mean vectors with a leading year dim
  {hemi}_monthly_coarse.zarr   2-degree mean vectors + pooled speed_p95 for
                               the vector-field and contour views
"""
from __future__ import annotations
import numpy as np
import pandas as pd
import xarray as xr
from zarr.codecs import GzipCodec

from psc import config

MEAN_CHUNKS = {"month": 12, "level": -1, "latitude": 8, "longitude": 16}
ROSE_CHUNKS = {"month": 1, "level": 1, "latitude": -1, "longitude": -1,
               "sector": -1, "speed_class": -1}
ENC = lambda: {"compressors": [GzipCodec(level=5)]}  # browser-safe codec


def _encode_all(ds: xr.Dataset) -> dict:
    return {v: ENC() for v in ds.data_vars}


def monthly_products(hemi: str, cfg: dict) -> None:
    ds = xr.open_zarr(f"{cfg['paths']['cube']}/{hemi}.zarr", consolidated=True)
    ds = ds.drop_encoding()  # cube chunk/codec encoding must not leak into viz writes
    nsec = int(cfg["viz"]["sectors"])
    months = xr.DataArray(pd.DatetimeIndex(ds.time.values).month, dims="time",
                          coords={"time": ds.time})
    ds = ds.assign_coords(month=months)
    month_axis = np.arange(1, 13)
    month_np = months.values

    # explicit month masks instead of groupby (chunked-coord groupby API drift);
    # also yields the fixed 12-month axis consumers index into, NaN where the
    # window has no samples. EAGER per month: evaluating all months in one
    # lazy graph at write time OOMs on full-year cubes.
    def _monthly(da, month_of, reducer):
        pieces = []
        for m in month_axis:
            idx = (month_of == m).nonzero()[0]
            if len(idx) == 0:
                pieces.append(xr.full_like(da.isel(time=0, drop=True),
                                           np.nan).compute().astype("f4"))
            else:
                pieces.append(reducer(da.isel(time=idx)).compute().astype("f4"))
        return xr.concat(pieces, dim="month").assign_coords(month=month_axis)

    mean = xr.Dataset({
        "mean_u": _monthly(ds["u_component_of_wind"], month_np,
                           lambda d: d.mean("time")),
        "mean_v": _monthly(ds["v_component_of_wind"], month_np,
                           lambda d: d.mean("time")),
        "mean_speed": _monthly(ds["wind_speed"], month_np,
                               lambda d: d.mean("time")),
        "speed_p95": _monthly(ds["wind_speed"].chunk({"time": -1}), month_np,
                              lambda d: d.quantile(0.95, "time")
                                         .drop_vars("quantile")),
    })
    mean["mean_u"].attrs["note"] = "mean of components; direction of mean vector = atan2(mean_v, mean_u)"
    mean["mean_speed"].attrs["note"] = "mean of scalar speed (>= |mean vector|)"
    if "below_surface" in ds:
        mean["below_surface"] = ds["below_surface"].astype("i1")

    # fixed physical speed-class edges from config (lower edges; last open-ended)
    edges_mps = [float(x) for x in
                 cfg["viz"].get("speed_class_edges_mps", [0, 5, 10, 15, 20])]
    ncls = len(edges_mps)

    sec = np.floor(((ds["wind_dir"] + 360 / nsec / 2) % 360) / (360 / nsec))
    cls = xr.zeros_like(ds["wind_speed"])
    for i, e in enumerate(edges_mps[1:], start=1):
        cls = xr.where(ds["wind_speed"] >= e, i, cls)
    # invalid samples must NOT bin (a NaN->int cast is undefined and lands in
    # sector 0 / class 0); send them to a sentinel bin no counter matches
    valid = np.isfinite(ds["wind_dir"]) & np.isfinite(ds["wind_speed"])
    flat = xr.where(valid, sec * ncls + cls, -1).astype("i2")

    # eager per-month numpy histograms: one month of flat bins in RAM at a
    # time (~1.7 GB full-year) instead of a 720-reduction lazy graph
    nlev, nlat, nlon = ds.sizes["level"], ds.sizes["latitude"], ds.sizes["longitude"]
    rose_np = np.zeros((12, nlev, nlat, nlon, nsec, ncls), np.uint16)
    for m in range(1, 13):
        tsel = (month_np == m).nonzero()[0]
        if len(tsel) == 0:
            continue
        arr = flat.isel(time=tsel).values  # (nt, level, lat, lon) int16
        for k in range(nsec * ncls):
            rose_np[m - 1, :, :, :, k // ncls, k % ncls] = (arr == k).sum(axis=0)
        del arr
    rose = xr.DataArray(
        rose_np,
        dims=("month", "level", "latitude", "longitude", "sector", "speed_class"),
        coords={"month": np.arange(1, 13), "sector": np.arange(nsec),
                "speed_class": np.arange(ncls), "level": ds.level,
                "latitude": ds.latitude, "longitude": ds.longitude},
        name="rose",
        attrs={"sector_convention": "direction wind blows FROM; sector 0 centered N, clockwise",
               "speed_class": "class i spans [edges[i], edges[i+1]) m/s; last class "
                              "open-ended; lower edges in speed_class_edges"})
    edges_da = xr.DataArray(
        np.asarray(edges_mps, dtype="f4"), dims=("speed_class",),
        coords={"speed_class": np.arange(ncls)},
        attrs={"long_name": "lower edge of each speed class", "units": "m s-1",
               "note": "last class is open-ended (>= last edge)"})
    out = mean.assign(rose=rose, speed_class_edges=edges_da)
    out["mean_u"] = out["mean_u"].chunk(MEAN_CHUNKS)
    out["mean_v"] = out["mean_v"].chunk(MEAN_CHUNKS)
    out["mean_speed"] = out["mean_speed"].chunk(MEAN_CHUNKS)
    out["speed_p95"] = out["speed_p95"].chunk(MEAN_CHUNKS)
    out["rose"] = out["rose"].chunk(ROSE_CHUNKS)
    path = f"{cfg['paths']['viz']}/{hemi}_monthly.zarr"
    out.to_zarr(path, mode="w", consolidated=True, encoding=_encode_all(out))
    print(f"wrote {path}")

    # per-year mean vectors for the client-side year-range control
    wy = ds["window_year"].values.astype(int)
    uyears = sorted(set(wy.tolist()))

    def _per_year(da):
        outs = []
        for y in uyears:
            ysel = (wy == y).nonzero()[0]
            outs.append(_monthly(da.isel(time=ysel), month_np[wy == y],
                                 lambda d: d.mean("time")))
        return xr.concat(outs, dim="window_year").assign_coords(window_year=uyears)

    by_year = xr.Dataset({
        "mean_u": _per_year(ds["u_component_of_wind"]),
        "mean_v": _per_year(ds["v_component_of_wind"]),
        "mean_speed": _per_year(ds["wind_speed"]),
    })
    by_year = by_year.chunk({"window_year": -1, **MEAN_CHUNKS})
    path = f"{cfg['paths']['viz']}/{hemi}_monthly_by_year.zarr"
    by_year.to_zarr(path, mode="w", consolidated=True, encoding=_encode_all(by_year))
    print(f"wrote {path}")

    # coarse field for the vector-field and contour views; block-averaging
    # p95 is an approximation (a true 2-degree p95 needs the hourly samples)
    # but is display-adequate for the shaded contour map
    step = int(round(cfg["viz"]["coarse_deg"] / abs(float(ds.latitude[1] - ds.latitude[0]))))
    coarse = mean[["mean_u", "mean_v", "mean_speed", "speed_p95"]].coarsen(
        latitude=step, longitude=step, boundary="trim").mean()
    coarse["speed_p95"].attrs["note"] = (
        "p95 of 6-hourly wind speed per fine cell, block-averaged to the "
        "coarse display grid (approximate at this resolution)")
    coarse = coarse.chunk({"month": 1, "level": 1, "latitude": -1, "longitude": -1})
    path = f"{cfg['paths']['viz']}/{hemi}_monthly_coarse.zarr"
    coarse.to_zarr(path, mode="w", consolidated=True, encoding=_encode_all(coarse))
    print(f"wrote {path}")


def emit_transitions_json(cfg: dict) -> None:
    """Browser-readable copy of the vortex transition dates (parquet isn't
    natively readable in browsers; the dashboard's vortex calendar needs it)."""
    import json

    import gcsfs
    fs = gcsfs.GCSFileSystem(project=cfg["project_id"])
    try:
        df = pd.read_parquet(f"{cfg['paths']['indices']}/vortex_transitions.parquet")
    except (FileNotFoundError, OSError):
        print("no vortex_transitions.parquet yet; skipping JSON emit", flush=True)
        return
    date = lambda v: None if pd.isna(v) else str(pd.Timestamp(v).date())
    recs = [{"hemisphere": r.hemisphere, "window_year": int(r.window_year),
             "level_hpa": int(r.level_hpa),
             "spring_final": date(r.spring_final), "fall_onset": date(r.fall_onset)}
            for r in df.itertuples()]
    out = f"{cfg['paths']['viz']}/vortex_transitions.json"
    with fs.open(out, "w") as f:
        json.dump({"note": "per-window-year polar vortex transition dates; "
                           "spring_final = onset of the summer easterly regime, "
                           "fall_onset = first sustained westerlies after it",
                   "transitions": recs}, f, indent=1)
    print(f"wrote {out}", flush=True)


def main() -> None:
    cfg = config.load()
    for hemi in config.HEMIS:
        monthly_products(hemi, cfg)
    emit_transitions_json(cfg)


if __name__ == "__main__":
    main()
