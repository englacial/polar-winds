"""Load params.yaml and derive common paths/constants."""
from __future__ import annotations
import pathlib
import yaml

_CFG_PATH = pathlib.Path(__file__).resolve().parents[2] / "config" / "params.yaml"


def load() -> dict:
    with open(_CFG_PATH) as f:
        cfg = yaml.safe_load(f)
    p = f"gs://{cfg['bucket']}/{cfg['output_prefix']}"
    cfg["paths"] = {
        "raw": f"{p}/raw",                      # raw/{hemi}/year=YYYY.zarr
        "cube": f"{p}/cube",                    # cube/{hemi}.zarr
        "stats": f"{p}/stats",
        "viz": f"{p}/viz",
        "indices": f"{p}/indices",
        "manifest": f"{p}/manifest.json",
    }
    return cfg


HEMIS = ("arctic", "antarctic")
G0 = 9.80665  # m s-2, WMO standard gravity for geopotential height
