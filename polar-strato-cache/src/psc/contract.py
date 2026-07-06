"""Write/refresh manifest.json -- the Data Contract consumed by all viz layers."""
from __future__ import annotations
import datetime
import json
import subprocess

import gcsfs
import xarray as xr

from psc import config


def _store_entry(path: str) -> dict:
    ds = xr.open_zarr(path, consolidated=True)
    return {
        "path": path.removeprefix("gs://"),
        "dims": {k: int(v) for k, v in ds.sizes.items()},
        "variables": {v: {"dims": list(ds[v].dims),
                          "dtype": str(ds[v].dtype),
                          "attrs": {k: str(a) for k, a in ds[v].attrs.items()}}
                      for v in ds.data_vars},
        "coords": {c: [str(ds[c].values.min()), str(ds[c].values.max())]
                   for c in ("level", "latitude", "longitude") if c in ds.coords},
    }


def main() -> None:
    cfg = config.load()
    p = cfg["paths"]
    try:
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    except Exception:
        commit = "unknown"
    src = xr.open_zarr(cfg["source_store"], chunks=None,
                       storage_options=dict(token="anon"))
    manifest = {
        "schema": "era5-polar", "schema_major": 1, "schema_minor": 2,
        # minor 2: full-year windows; window_year == calendar year in both hemis
        "generated": datetime.datetime.now(datetime.UTC).isoformat(),
        "pipeline_commit": commit,
        "source": {"store": cfg["source_store"],
                   "attrs": {k: str(v) for k, v in src.attrs.items()}},
        "conventions": {
            "wind_direction": "meteorological: blowing FROM, 0=N, clockwise degrees",
            "altitude": "geopotential height (z/g0), meters",
            "relative_humidity": "w.r.t. water unless attrs say ice-scaled; see store attrs",
        },
        "stations": cfg["stations"],
        "years": cfg["years"],
        "stores": {},
        "viz": {"sectors": cfg["viz"]["sectors"],
                "speed_classes": cfg["viz"]["speed_classes"],
                "speed_class_edges_mps": cfg["viz"].get("speed_class_edges_mps")},
    }
    for hemi in config.HEMIS:
        for key, path in {
            f"cube_{hemi}": f"{p['cube']}/{hemi}.zarr",
            f"stats_{hemi}_calendar": f"{p['stats']}/{hemi}_calendar.zarr",
            f"stats_{hemi}_relative": f"{p['stats']}/{hemi}_relative.zarr",
            f"stats_{hemi}_roses": f"{p['stats']}/{hemi}_roses.zarr",
            f"viz_{hemi}_monthly": f"{p['viz']}/{hemi}_monthly.zarr",
            f"viz_{hemi}_monthly_by_year": f"{p['viz']}/{hemi}_monthly_by_year.zarr",
            f"viz_{hemi}_monthly_coarse": f"{p['viz']}/{hemi}_monthly_coarse.zarr",
        }.items():
            try:
                manifest["stores"][key] = _store_entry(path)
            except FileNotFoundError:
                manifest["stores"][key] = {"path": path.removeprefix("gs://"),
                                           "status": "missing"}
    fs = gcsfs.GCSFileSystem(project=cfg["project_id"])
    tj = f"{p['viz']}/vortex_transitions.json"
    manifest["stores"]["viz_vortex_transitions"] = {
        "path": tj.removeprefix("gs://"), "format": "json",
        **({} if fs.exists(tj) else {"status": "missing"})}
    with fs.open(p["manifest"], "w") as f:
        json.dump(manifest, f, indent=2)
    print(f"wrote {p['manifest']}")


if __name__ == "__main__":
    main()
