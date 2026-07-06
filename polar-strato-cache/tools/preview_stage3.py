"""Stage 3 only (viz products + manifest) against the preview prefix.
Requires the preview cubes to exist (run preview_build.py first)."""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "src"))
from psc import config

PREVIEW_PREFIX = "era5-polar/preview"
_orig_load = config.load


def _preview_load() -> dict:
    cfg = _orig_load()
    cfg["output_prefix"] = PREVIEW_PREFIX
    cfg["years"] = [2016]
    p = f"gs://{cfg['bucket']}/{PREVIEW_PREFIX}"
    cfg["paths"] = {
        "raw": f"{p}/raw", "cube": f"{p}/cube", "stats": f"{p}/stats",
        "viz": f"{p}/viz", "indices": f"{p}/indices",
        "manifest": f"{p}/manifest.json",
    }
    return cfg


config.load = _preview_load

from psc import build_viz, contract  # noqa: E402

print("== stage 3: viz products + manifest ==", flush=True)
build_viz.main()
contract.main()
print("PREVIEW_BUILD_DONE", flush=True)
