"""One-week end-to-end smoke test. Run BEFORE launching the full Stage 1 job.

Requires GCP credentials with write access to the configured bucket and network
access to the public ARCO bucket. Streams ~130 GB logical (28 timesteps x 5 vars);
run it from a us-central1 notebook/VM, not a laptop.
"""
import pandas as pd
import pytest
import xarray as xr

from psc import config, extract


@pytest.fixture(scope="module")
def cfg():
    c = config.load()
    if c["bucket"] == "FILL_ME":
        pytest.skip("configure bucket in params.yaml first")
    return c


def test_source_contract(cfg):
    src = extract.open_source(cfg)
    variables, derive_rh = extract.resolve_variables(src, cfg)
    assert "u_component_of_wind" in variables
    for lev in cfg["levels_hpa"]:
        assert lev in src.level.values
    # chunk layout assumption the whole design rests on:
    u = src["u_component_of_wind"]
    assert u.encoding.get("chunks", u.chunks)[0] in (1, (1,)), \
        "source no longer chunked time=1 -- revisit extraction strategy"
    print("RH derivation needed:", derive_rh)


def test_one_week_extract(cfg, monkeypatch):
    year = cfg["years"][0]
    # limit to 7 days by monkeypatching the time index helper
    orig = extract._year_times
    monkeypatch.setattr(extract, "_year_times",
                        lambda ds, y, s: orig(ds, y, s)[:28])
    extract.extract_year(year, cfg)
    for hemi in config.HEMIS:
        ds = xr.open_zarr(f"{cfg['paths']['raw']}/{hemi}/year={year}.zarr",
                          consolidated=False)
        assert ds.sizes["time"] == 28
        assert set(ds.level.values) == set(cfg["levels_hpa"])
        smax = float(ds["wind_speed"].max()) if "wind_speed" in ds else \
            float((ds.u_component_of_wind**2 + ds.v_component_of_wind**2).max()) ** 0.5
        assert 0 < smax < 150
