"""Per-year polar vortex transition dates from zonal-mean zonal wind at 60 deg lat.

Spring final reversal: last date u60 crosses westerly->easterly with no sustained
recovery until fall. Fall reversal: first date of sustained (persistence_days)
westerlies after the summer easterly period. Computed at 100, 70 hPa from the raw
caches; 10 hPa is fetched directly from the source store (cheap: one level's chunks
are included in reads we already made -- here we just read u at 6-hourly cadence).
"""
from __future__ import annotations
import numpy as np
import pandas as pd
import xarray as xr

from psc import config

PERSISTENCE_DAYS = 5
INDEX_LEVELS_LOCAL = (100, 70)
INDEX_LEVEL_SOURCE = 10


def _daily_u60(u: xr.DataArray, lat60: float) -> pd.Series:
    # callers may pass data with latitude already selected (scalar coord)
    if "latitude" in u.dims:
        u = u.sel(latitude=lat60, method="nearest")
    z = u.mean("longitude") if "longitude" in u.dims else u
    s = z.to_series() if "time" not in z.dims else z.to_pandas()
    return s.resample("1D").mean()


MIN_SUMMER_DAYS = 14  # a genuine summer easterly regime, not a synoptic dip


def _reversal_dates(u60: pd.Series, hemi: str) -> dict:
    """Return spring_final and fall_onset dates for one seasonal cycle series.

    Spring final reversal = onset of the longest easterly regime (easterly runs
    merged across westerly interludes shorter than PERSISTENCE_DAYS); fall
    onset = first sustained westerlies after that regime. Either may be absent
    (e.g. 100 hPa at 60S stays westerly year-round) -> NaT.
    """
    # Westerly is u>0 in NH; in SH the winter vortex is also westerly (u>0).
    s = u60.dropna()
    out = {"spring_final": None, "fall_onset": None}
    if len(s) == 0:
        return out
    w = (s.values > 0)
    n = len(w)
    runs, i = [], 0
    while i < n:                       # maximal easterly runs [start, end]
        if not w[i]:
            j = i
            while j + 1 < n and not w[j + 1]:
                j += 1
            runs.append([i, j])
            i = j + 1
        else:
            i += 1
    merged: list[list[int]] = []
    for r in runs:                     # merge across short westerly interludes
        if merged and r[0] - merged[-1][1] - 1 < PERSISTENCE_DAYS:
            merged[-1][1] = r[1]
        else:
            merged.append(list(r))
    if not merged:
        return out
    best = max(merged, key=lambda r: r[1] - r[0])
    if best[1] - best[0] + 1 < MIN_SUMMER_DAYS:
        return out
    out["spring_final"] = s.index[best[0]]
    run = 0
    for i in range(best[1] + 1, n):    # first sustained westerlies afterwards
        run = run + 1 if w[i] else 0
        if run >= PERSISTENCE_DAYS:
            out["fall_onset"] = s.index[i - PERSISTENCE_DAYS + 1]
            break
    return out


def relative_days(times: pd.DatetimeIndex, table: dict) -> np.ndarray:
    """Signed days from each timestamp to the NEAREST transition date.

    Joining by window-year label is wrong for the antarctic, whose cycles are
    labeled by their July start year: a calendar-year window's Jan-Jun samples
    belong to the PREVIOUS cycle's transitions. Nearest-in-time is unambiguous
    (transitions are ~annual) and correct for both hemispheres.
    """
    dates = sorted(pd.Timestamp(d) for d in table.values()
                   if d is not None and not pd.isna(d))
    out = np.full(len(times), np.nan, np.float32)
    if not dates:
        return out
    # normalize to ns explicitly: .asi8 units follow the index's resolution,
    # which pandas >=2 may infer as s/us depending on construction
    arr = np.array(dates, dtype="datetime64[ns]").astype("int64")
    tt = times.values.astype("datetime64[ns]").astype("int64")
    idx = np.searchsorted(arr, tt)
    lo = np.clip(idx - 1, 0, len(arr) - 1)
    hi = np.clip(idx, 0, len(arr) - 1)
    dlo = (tt - arr[lo]) / 86400e9
    dhi = (tt - arr[hi]) / 86400e9
    pick = np.where(np.abs(dlo) <= np.abs(dhi), dlo, dhi).astype(np.float32)
    pick[np.abs(pick) > 200] = np.nan  # beyond any cycle's reach (series edges)
    return pick


def resolve_transition_tables(indices: pd.DataFrame, hemi: str,
                              levels=(100, 70, 10)) -> tuple[dict, dict]:
    """Per-year spring/fall transition dates with level fallback.

    100 hPa is the operative level for the mission band, but its reversal can
    be undefined in a given year (60S stays westerly at 100 hPa); fall back to
    70 then 10 hPa so the relative coordinates stay usable.
    """
    sub = indices[indices.hemisphere == hemi]
    spring: dict = {}
    fall: dict = {}
    for y in sorted({int(v) for v in sub.window_year}):
        # spring and fall fall back through the levels INDEPENDENTLY: a level
        # can define the spring reversal but not the fall onset (e.g. a
        # truncated final year), and the other coordinate shouldn't be lost
        for col, table in (("spring_final", spring), ("fall_onset", fall)):
            for lev in levels:
                row = sub[(sub.window_year == y) & (sub.level_hpa == lev)]
                if len(row) and not pd.isna(row.iloc[0][col]):
                    table[y] = row.iloc[0][col]
                    break
    return spring, fall


def compute(cfg: dict) -> pd.DataFrame:
    # per-(hemi, year) checkpoint: each pair costs ~6 min of full-globe reads,
    # and Spot preemption mid-compute must not restart the whole table
    ckpt = f"{cfg['paths']['indices']}/vortex_transitions.partial.parquet"
    try:
        rows = pd.read_parquet(ckpt).to_dict("records")
    except (FileNotFoundError, OSError):
        rows = []
    done = {(r["hemisphere"], r["window_year"]) for r in rows
            if r["level_hpa"] == INDEX_LEVEL_SOURCE}
    if done:
        print(f"[indices] resuming; {len(done)} hemi-year pairs already done", flush=True)
    src = xr.open_zarr(cfg["source_store"], chunks=None,
                       storage_options=dict(token="anon"))
    for hemi in config.HEMIS:
        lat60 = 60.0 if hemi == "arctic" else -60.0
        for year in cfg["years"]:
            if (hemi, year) in done:
                continue
            # cycle window centered on the local summer (matches seasonal windows)
            t0, t1 = ((f"{year}-01-01", f"{year}-12-31") if hemi == "arctic"
                      else (f"{year}-07-01", f"{year + 1}-06-30"))
            for lev in INDEX_LEVELS_LOCAL:
                pieces = []
                # sorted() matters: set iteration order is hash-dependent and a
                # reversed concat makes a non-monotonic time index that .sel rejects
                for y in sorted({year} if hemi == "arctic" else {year, year + 1}):
                    store = f"{cfg['paths']['raw']}/{hemi}/year={y}.zarr"
                    try:
                        ds = xr.open_zarr(store, consolidated=False)
                    except FileNotFoundError:
                        continue
                    pieces.append(ds["u_component_of_wind"].sel(level=lev))
                if not pieces:
                    continue
                u = xr.concat(pieces, dim="time").sortby("time").sel(time=slice(t0, t1))
                dates = _reversal_dates(_daily_u60(u, lat60), hemi)
                rows.append({"hemisphere": hemi, "window_year": year,
                             "level_hpa": lev, **dates})
            # 10 hPa index straight from source (6-hourly to limit reads)
            u10 = (src["u_component_of_wind"]
                   .sel(level=INDEX_LEVEL_SOURCE, latitude=lat60, method="nearest")
                   .sel(time=slice(t0, t1)))
            u10 = u10.isel(time=slice(None, None, 6)).load()
            dates = _reversal_dates(_daily_u60(u10, lat60), hemi)
            rows.append({"hemisphere": hemi, "window_year": year,
                         "level_hpa": INDEX_LEVEL_SOURCE, **dates})
            pd.DataFrame(rows).to_parquet(ckpt)
            print(f"[indices {hemi} {year}] done", flush=True)
    return pd.DataFrame(rows)


def main() -> None:
    cfg = config.load()
    df = compute(cfg)
    path = f"{cfg['paths']['indices']}/vortex_transitions.parquet"
    df.to_parquet(path)
    print(df.to_string(index=False))
    print(f"wrote {path}")


if __name__ == "__main__":
    main()
