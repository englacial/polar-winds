import { useEffect, useMemo, useState } from "react";
import { T, card } from "./tokens";
import { initialState, type AppState, type CustomPin, type Region } from "./state";
import { loadManifest, SYNTHETIC_ALLOWED, type Manifest } from "./data/contract";
import { Climatology } from "./data/climatology";
import { ControlsCard, monthName } from "./components/ControlsCard";
import { WindRoseMap, type StationDef } from "./components/WindRoseMap";
import { VerticalProfile } from "./components/VerticalProfile";
import { SpeedHistogram } from "./components/SpeedHistogram";
import { VectorFieldMap } from "./components/VectorFieldMap";
import { ContoursMap, type ContourStat } from "./components/ContoursMap";
import { VortexCalendar } from "./components/VortexCalendar";
import { SelectedRose } from "./components/SelectedRose";
import { RoseLegend, SpeedLegend } from "./components/Legend";
import { SyntheticWarning } from "./components/SyntheticWarning";

// Fallback station list (mirrors config/params.yaml stations verbatim); the
// manifest wins when present. Exact-pole coords are safe: rendering clamps
// via safeLat() at the projection boundary.
const FALLBACK_STATIONS: Record<Region, { name: string; lat: number; lon: number }[]> = {
  greenland: [
    { name: "Summit", lat: 72.58, lon: -38.46 },
    { name: "Qaanaaq", lat: 77.47, lon: -69.23 },
    { name: "Station Nord", lat: 81.6, lon: -16.64 },
    { name: "Tasiilaq", lat: 65.61, lon: -37.63 },
    { name: "Kangerlussuaq", lat: 67.01, lon: -50.69 },
    { name: "Narsarsuaq", lat: 61.15, lon: -45.43 },
    { name: "Ilulissat", lat: 69.22, lon: -51.1 },
  ],
  antarctica: [
    { name: "South Pole", lat: -90.0, lon: 0 },
    { name: "Vostok", lat: -78.46, lon: 106.84 },
    { name: "Dome C", lat: -75.1, lon: 123.33 },
    { name: "McMurdo", lat: -77.85, lon: 166.67 },
    { name: "Casey", lat: -66.28, lon: 110.53 },
    { name: "Mawson", lat: -67.6, lon: 62.87 },
  ],
};
const DEFAULT_YEARS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025];
const SMAX = 30; // profile color-scale ceiling, m/s; values above clamp to the top color

export default function App() {
  const [manifest, setManifest] = useState<Manifest | null | "loading">("loading");
  useEffect(() => { loadManifest().then(setManifest).catch(() => setManifest(null)); }, []);

  // years come from the manifest (data contract); DEFAULT_YEARS covers the
  // synthetic mode and the gap before the manifest loads
  const years = (manifest && manifest !== "loading" && manifest.years?.length
    ? manifest.years : DEFAULT_YEARS);
  const [state, setState] = useState<AppState>(() =>
    initialState([years[0], years[years.length - 1]]));
  useEffect(() => {  // clamp a stale year range once the manifest's years land
    setState((s) => {
      const lo = Math.max(years[0], Math.min(s.yearRange[0], years[years.length - 1]));
      const hi = Math.max(lo, Math.min(s.yearRange[1], years[years.length - 1]));
      return lo === s.yearRange[0] && hi === s.yearRange[1]
        ? s : { ...s, yearRange: [lo, hi] };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [years.join()]);

  const clim = useMemo(
    () => new Climatology(manifest === "loading" ? null : manifest, years),
    [manifest],
  );

  const regionKey = state.region === "greenland" ? "greenland" : "antarctica";
  const base = (manifest && manifest !== "loading" && manifest.stations
    ? (manifest.stations as never)[regionKey] : null) ?? FALLBACK_STATIONS[state.region];
  const stations: StationDef[] = useMemo(
    () => [
      ...base.map((s: { name: string; lat: number; lon: number }) => ({ ...s, isCustom: false })),
      ...state.custom[state.region].map((p) => ({ ...p, isCustom: true })),
    ],
    [base, state.custom, state.region],
  );
  const station = stations[Math.min(state.station, stations.length - 1)];
  const customCount = state.custom[state.region].length;

  const set = (patch: Partial<AppState>) => setState((s) => ({ ...s, ...patch }));
  const partialYears = state.yearRange[0] !== years[0] ||
    state.yearRange[1] !== years[years.length - 1];
  const [mapTab, setMapTab] = useState<"roses" | "vectors" | "contours">("roses");
  const [contourStat, setContourStat] = useState<ContourStat>("mean");
  // profile x-axis anchor: July-start keeps the austral seasonal cycle contiguous
  const [profStart, setProfStart] = useState<0 | 6>(0);
  // below this width the profile card wraps under the map card; the map card
  // should then take the full row instead of staying a fixed 380px column
  const narrow = useBreakpoint("(max-width: 926px)");
  // phone-sized: tighter padding, no fixed min widths, left-aligned header
  const mobile = useBreakpoint("(max-width: 560px)");
  // ONE speed color scale shared by every continuously-colored view (profile
  // heatmap + vector field): auto = the max 30/45/60/90 tier reported by the
  // views currently on screen; a number = user-fixed clamp (both legends'
  // selectors bind to this same state)
  const [profAuto, setProfAuto] = useState(SMAX);
  const [vecAuto, setVecAuto] = useState(SMAX);
  const [conAuto, setConAuto] = useState(SMAX);
  const [scaleMode, setScaleMode] = useState<"auto" | number>(20);
  const autoSmax = mapTab === "vectors" ? Math.max(profAuto, vecAuto)
    : mapTab === "contours" ? Math.max(profAuto, conAuto) : profAuto;
  const smax = scaleMode === "auto" ? autoSmax : scaleMode;

  // months with loaded data for the active region (seasonal windows only);
  // if the selected month loses its data on a region switch, snap to the
  // nearest available month
  const [monthsAvail, setMonthsAvail] = useState<boolean[]>(Array(12).fill(true));
  useEffect(() => {
    let cancelled = false;
    clim.monthsAvailable(state.region).then((avail) => {
      if (cancelled) return;
      setMonthsAvail(avail);
      if (!avail[state.month] && avail.some(Boolean)) {
        const nearest = [...Array(12).keys()].filter((m) => avail[m])
          .sort((a, b) => Math.abs(a - state.month) - Math.abs(b - state.month))[0];
        set({ month: nearest });
      }
    }).catch(() => { if (!cancelled) setMonthsAvail(Array(12).fill(true)); });
    return () => { cancelled = true; };
  }, [clim, state.region, state.month]);

  // Production builds compile the synthetic fallback out entirely (see
  // SYNTHETIC_ALLOWED): without it, don't render the dashboard until the
  // manifest is here, and show an error screen instead of synthetic data if
  // it never arrives.
  if (!SYNTHETIC_ALLOWED && manifest === "loading") {
    return <FullPageNote text="Loading data…" />;
  }
  if (!SYNTHETIC_ALLOWED && manifest === null) {
    return (
      <FullPageNote text="Couldn't load the wind climatology data.">
        <button onClick={() => window.location.reload()}
          style={{ marginTop: 12, padding: "6px 14px", borderRadius: 6,
            border: `1px solid ${T.accent}`, background: T.accent, color: "#fff",
            font: `600 12px ${T.mono}`, cursor: "pointer" }}>
          Retry
        </button>
      </FullPageNote>
    );
  }

  return (
    <div style={{ maxWidth: 1180, margin: "0 auto", padding: mobile ? "14px 12px 32px" : "22px 24px 40px" }}>
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between",
        gap: 16, flexWrap: "wrap", marginBottom: 16 }}>
        <div>
          <div style={{ font: `500 11px ${T.mono}`, letterSpacing: ".08em",
            color: T.textMuted, textTransform: "uppercase" }}>Interactive explorer</div>
          <h1 style={{ fontSize: 23, fontWeight: 700, color: T.textPrimary,
            margin: "5px 0 0", letterSpacing: "-.01em" }}>Polar wind explorer</h1>
        </div>
        <div style={{ font: `400 12px ${T.sans}`, color: "#6b7885", textAlign: mobile ? "left" : "right", lineHeight: 1.7 }}>
          <a href="https://cds.climate.copernicus.eu/datasets/reanalysis-era5-pressure-levels"
            target="_blank" rel="noreferrer" style={headerLink}>ERA5</a>
          {" "}data from Google's{" "}
          <a href="https://github.com/google-research/arco-era5"
            target="_blank" rel="noreferrer" style={headerLink}>ARCO ERA5</a> dataset<br />
          Processing and visualization code on{" "}
          <a href="https://github.com/englacial/polar-winds" target="_blank" rel="noreferrer"
            style={{ ...headerLink, whiteSpace: "nowrap" }}>
            <GitHubMark /> GitHub</a><br />
          Built by{" "}
          <a href="https://englacial.org" target="_blank" rel="noreferrer"
            style={{ ...headerLink, whiteSpace: "nowrap" }}>
            <img src="logos/icon_englacial.png" alt="" style={headerLogo} /> Englacial</a>
          {" "}with support from{" "}
          <a href="https://astera.org" target="_blank" rel="noreferrer"
            style={{ ...headerLink, whiteSpace: "nowrap" }}>
            <img src="logos/icon_astera.png" alt="" style={headerLogo} /> Astera</a>
        </div>
      </div>

      <SyntheticWarning manifest={manifest} />

      <ControlsCard state={state} years={years} monthsAvailable={monthsAvail}
        onRegion={(region) => set({ region, station: 0 })}
        onMonth={(month) => set({ month })}
        onLevel={(levelIdx) => set({ levelIdx })}
        onYearRange={(yearRange) => set({ yearRange })} />

      <div style={{ display: "flex", gap: 18, alignItems: "stretch", flexWrap: "wrap" }}>
        <div style={{ ...card, flex: narrow ? "1 1 100%" : "0 0 380px" }}>
          <div style={{ padding: "16px 18px 14px" }}>
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
              <h3 style={{ fontSize: 14, fontWeight: 600, color: T.textPrimary, margin: 0 }}>
                {mapTab === "roses" ? "Wind roses"
                  : mapTab === "vectors" ? "Vector field" : "Speed contours"}{" "}
                <span style={{ font: `400 11px ${T.mono}`, color: T.textMuted2 }}>
                  {monthName(state.month)} · {labelFor(state.levelIdx)}
                </span>
              </h3>
              <div style={{ display: "flex", gap: 4 }}>
                {(["roses", "vectors", "contours"] as const).map((tab) => (
                  <button key={tab} onClick={() => setMapTab(tab)}
                    style={{ padding: "3px 8px", borderRadius: 5,
                      border: `1px solid ${mapTab === tab ? T.accent : T.guideOuter}`,
                      background: mapTab === tab ? T.accent : "#fff",
                      color: mapTab === tab ? "#fff" : T.textBody,
                      font: `600 10.5px ${T.mono}`, cursor: "pointer" }}>
                    {tab === "roses" ? "Roses" : tab === "vectors" ? "Vectors" : "Contours"}
                  </button>
                ))}
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8, marginTop: 5 }}>
              <p style={{ fontSize: 11.5, color: T.textBody2, margin: 0, lineHeight: 1.4 }}>
                {mapTab === "roses"
                  ? "Click empty map to drop a rose · click a station for its profile"
                  : mapTab === "vectors"
                    ? "Monthly-mean wind vectors on a 2° grid · color and length = mean speed"
                    : `Shaded monthly ${contourStat === "p95" ? "P95" : "mean"} speed, 2° grid · contour lines every ${smax > 40 ? 10 : 5} m/s`}
              </p>
              {mapTab === "contours" && (
                <div style={{ display: "flex", gap: 4 }}>
                  {(["mean", "p95"] as const).map((s) => (
                    <button key={s} onClick={() => setContourStat(s)}
                      style={{ padding: "3px 8px", borderRadius: 5,
                        border: `1px solid ${contourStat === s ? T.accent : T.guideOuter}`,
                        background: contourStat === s ? T.accent : "#fff",
                        color: contourStat === s ? "#fff" : T.textBody,
                        font: `600 10.5px ${T.mono}`, cursor: "pointer" }}>
                      {s === "mean" ? "Mean" : "P95"}
                    </button>
                  ))}
                </div>
              )}
              {mapTab === "roses" && customCount > 0 && (
                <button
                  style={{ padding: "3px 8px", borderRadius: 5, border: `1px solid ${T.accent}`,
                    background: "#fff", color: T.accent, font: `600 10.5px ${T.mono}`,
                    cursor: "pointer", whiteSpace: "nowrap" }}
                  onClick={() => setState((s) => ({ ...s,
                    custom: { ...s.custom, [s.region]: [] }, station: 0 }))}>
                  Clear pins ({customCount})
                </button>
              )}
            </div>
            <div style={{ width: narrow ? "100%" : 344,
              maxWidth: narrow ? 480 : undefined, margin: "8px auto 0" }}>
              {mapTab === "roses" ? (
                <WindRoseMap state={state} stations={stations} clim={clim}
                  levelIdx={state.levelIdx}
                  onSelect={(station) => set({ station })}
                  onDropPin={(pin: CustomPin) => setState((s) => {
                    const cur = [...s.custom[s.region], pin];
                    return { ...s, custom: { ...s.custom, [s.region]: cur },
                      station: base.length + cur.length - 1 };
                  })} />
              ) : mapTab === "vectors" ? (
                <VectorFieldMap state={state} clim={clim}
                  levelIdx={state.levelIdx} smax={smax} onDomain={setVecAuto} />
              ) : (
                <ContoursMap state={state} clim={clim} levelIdx={state.levelIdx}
                  smax={smax} stat={contourStat} onDomain={setConAuto} />
              )}
            </div>
            {mapTab === "roses" ? <RoseLegend edges={clim.speedClassEdges} />
              : <SpeedLegend smax={smax} compact mode={scaleMode} onMode={setScaleMode}
                  label={mapTab === "contours" && contourStat === "p95"
                    ? "P95 speed" : "mean speed"} />}
            <div style={{ marginTop: 16, paddingTop: 12, borderTop: `1px solid ${T.guideInner}` }}>
              <div style={{ lineHeight: 1.4 }}>
                <h3 style={{ display: "inline", fontSize: 14, fontWeight: 600, color: T.textPrimary, margin: 0 }}>
                  Vortex transitions
                </h3>
                <span style={{ marginLeft: 8, font: `400 11px ${T.mono}`, color: T.textMuted2 }}>
                  {state.yearRange[0]}–{state.yearRange[1]}
                </span>
              </div>
              <p style={{ fontSize: 11.5, color: T.textBody2, margin: "5px 0 8px", lineHeight: 1.4 }}>
                When the stratospheric flow flips each year: westerlies end
                (spring) and return (fall).{" "}
                <a href="https://www.climate.gov/news-features/blogs/polar-vortex/last-hurrah-polar-vortex"
                  target="_blank" rel="noreferrer"
                  style={{ color: "inherit", textDecorationColor: "#b6bec7", textUnderlineOffset: 2 }}>
                  About the polar vortex
                </a>
              </p>
              <VortexCalendar state={state} clim={clim} />
            </div>
          </div>
        </div>

        <div style={{ ...card, flex: "1 1 540px", minWidth: mobile ? 0 : 480 }}>
          <div style={{ padding: "16px 20px 16px" }}>
            <div style={{ marginBottom: 2, lineHeight: 1.4, display: "flex",
              alignItems: "baseline", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <div>
                <h3 style={{ display: "inline", fontSize: 14, fontWeight: 600, color: T.textPrimary, margin: 0 }}>
                  Vertical profile — {station.name}
                </h3>
                <span style={{ marginLeft: 8, font: `400 11px ${T.mono}`, color: T.textMuted2 }}>surface → 20 km · altitudes above MSL</span>
              </div>
              <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                <span style={{ font: `500 9.5px ${T.mono}`, color: T.textMuted2 }}>year starts</span>
                {([0, 6] as const).map((m) => (
                  <button key={m} onClick={() => setProfStart(m)}
                    style={{ padding: "3px 8px", borderRadius: 5,
                      border: `1px solid ${profStart === m ? T.accent : T.guideOuter}`,
                      background: profStart === m ? T.accent : "#fff",
                      color: profStart === m ? "#fff" : T.textBody,
                      font: `600 10.5px ${T.mono}`, cursor: "pointer" }}>
                    {m === 0 ? "Jan" : "Jul"}
                  </button>
                ))}
              </div>
            </div>
            <p style={{ fontSize: 11.5, color: T.textBody2, margin: "5px 0 0", lineHeight: 1.4 }}>
              Rows = altitude, columns = month. Cell color = mean speed, arrow = direction.
              Highlighted cell = current selection.
            </p>
            <div style={{ width: "100%", margin: "12px auto 0" }}>
              <VerticalProfile state={state} station={station} clim={clim}
                levelIdx={state.levelIdx} smax={smax} onDomain={setProfAuto}
                startMonth={profStart} />
            </div>
            <SpeedLegend smax={smax} mode={scaleMode} onMode={setScaleMode} />
            <div style={{ marginTop: 18, paddingTop: 14, borderTop: `1px solid ${T.guideInner}` }}>
              <div style={{ lineHeight: 1.4 }}>
                <h3 style={{ display: "inline", fontSize: 14, fontWeight: 600, color: T.textPrimary, margin: 0 }}>
                  Speed distribution — {station.name}
                </h3>
                <span style={{ marginLeft: 8, font: `400 11px ${T.mono}`, color: T.textMuted2 }}>
                  {monthName(state.month)} · {labelFor(state.levelIdx)}
                </span>
              </div>
              <p style={{ fontSize: 11.5, color: T.textBody2, margin: "5px 0 0", lineHeight: 1.4 }}>
                Share of 6-hourly samples per speed class. P95 computed from the
                full distribution, not the classes.
                {partialYears && " Distributions pool ALL years; the year range applies to mean values only."}
              </p>
              <div style={{ width: "100%", margin: "10px auto 0" }}>
                <SpeedHistogram state={state} station={station} clim={clim}
                  levelIdx={state.levelIdx} />
              </div>
            </div>
            <div style={{ marginTop: 18, paddingTop: 14, borderTop: `1px solid ${T.guideInner}` }}>
              <div style={{ lineHeight: 1.4 }}>
                <h3 style={{ display: "inline", fontSize: 14, fontWeight: 600, color: T.textPrimary, margin: 0 }}>
                  Wind rose — {station.name}
                </h3>
                <span style={{ marginLeft: 8, font: `400 11px ${T.mono}`, color: T.textMuted2 }}>
                  {monthName(state.month)} · {labelFor(state.levelIdx)}
                </span>
              </div>
              <p style={{ fontSize: 11.5, color: T.textBody2, margin: "5px 0 0", lineHeight: 1.4 }}>
                Petals point in the direction the wind blows <b>from</b>. Each
                6-hourly sample is binned into one of 12 direction sectors (30°
                each); petal length is the share of samples from that sector
                (guide rings = 10% and 25%), and the stacked colors split each
                sector by the speed classes above. The rose is oriented to match
                the map, and on a polar projection "up" is not north — the red
                line points toward true north at this station.
              </p>
              <div style={{ width: "100%", margin: "10px auto 0" }}>
                <SelectedRose state={state} station={station} clim={clim}
                  levelIdx={state.levelIdx} />
              </div>
            </div>
          </div>
        </div>
      </div>

      <footer style={{ marginTop: 26, paddingTop: 14, borderTop: `1px solid #d5dae0`,
        font: `400 10px ${T.mono}`, color: T.textMuted2, lineHeight: 1.55 }}>
        <p style={{ margin: "0 0 8px" }}>
          Data citation — this viewer reads ERA5 via{" "}
          <a href="https://github.com/google-research/arco-era5" target="_blank"
            rel="noreferrer" style={{ color: "inherit" }}>ARCO-ERA5</a>:
          Carver, Robert W, and Merose, Alex. (2023): ARCO-ERA5: An
          Analysis-Ready Cloud-Optimized Reanalysis Dataset. 22nd Conf. on AI
          for Env. Science, Denver, CO, Amer. Meteo. Soc, 4A.1,{" "}
          <a href="https://ams.confex.com/ams/103ANNUAL/meetingapp.cgi/Paper/415842"
            target="_blank" rel="noreferrer" style={{ color: "inherit" }}>
            ams.confex.com/ams/103ANNUAL/…/415842</a>.
        </p>
        <p style={{ margin: "0 0 8px" }}>
          Hersbach, H., Bell, B., Berrisford, P., Hirahara, S., Horányi, A.,
          Muñoz-Sabater, J., Nicolas, J., Peubey, C., Radu, R., Schepers, D.,
          Simmons, A., Soci, C., Abdalla, S., Abellan, X., Balsamo, G.,
          Bechtold, P., Biavati, G., Bidlot, J., Bonavita, M., De Chiara, G.,
          Dahlgren, P., Dee, D., Diamantakis, M., Dragani, R., Flemming, J.,
          Forbes, R., Fuentes, M., Geer, A., Haimberger, L., Healy, S.,
          Hogan, R.J., Hólm, E., Janisková, M., Keeley, S., Laloyaux, P.,
          Lopez, P., Lupu, C., Radnoti, G., de Rosnay, P., Rozum, I.,
          Vamborg, F., Villaume, S., Thépaut, J-N. (2017): Complete ERA5:
          Fifth generation of ECMWF atmospheric reanalyses of the global
          climate. Copernicus Climate Change Service (C3S) Data Store (CDS).
          (Accessed on 03-07-2026)
        </p>
        <p style={{ margin: "0 0 8px" }}>
          Hersbach et al. (2017) was downloaded from the Copernicus Climate
          Change Service (C3S) Climate Data Store. We thank C3S for allowing
          us to redistribute the data. The results contain modified Copernicus
          Climate Change Service information 2016–2025. Neither the European
          Commission nor ECMWF is responsible for any use that may be made of
          the Copernicus information or data it contains.
        </p>
        <p style={{ margin: "0 0 8px" }}>
          The climatologies shown here are re-processed derivatives of ERA5
          (polar-cap subsetting, coarsening to 0.5°, derived wind fields, and
          statistical summaries), not the original data. The derived Zarr
          stores are publicly readable at{" "}
          <a href="https://storage.googleapis.com/ice-infrastructure-era5-polar/era5-polar/v1/manifest.json"
            target="_blank" rel="noreferrer" style={{ color: "inherit" }}>
            gs://ice-infrastructure-era5-polar/era5-polar/v1</a>{" "}
          (start from the manifest), and the processing is documented at{" "}
          <a href="https://github.com/englacial/polar-winds/blob/main/docs/DATA.md"
            target="_blank" rel="noreferrer" style={{ color: "inherit" }}>
            englacial/polar-winds/docs/DATA.md</a>.
        </p>
        <p style={{ margin: "0 0 8px" }}>
          For informational purposes only. All information should be verified from the original ERA5 data by the user. Past climate conditions are not a predictor of future weather.
        </p>
      </footer>
    </div>
  );
}

import { LEVELS_KM } from "./data/climatology";
const labelFor = (levelIdx: number) =>
  LEVELS_KM[levelIdx] >= 1 ? `${LEVELS_KM[levelIdx]} km`
    : `${Math.round(LEVELS_KM[levelIdx] * 1000)} m`;

/** Minimal centered page used in place of the dashboard while the manifest
 * loads (or after it fails) in builds without the synthetic fallback. */
function FullPageNote({ text, children }: { text: string; children?: React.ReactNode }) {
  return (
    <div style={{ minHeight: "60vh", display: "flex", flexDirection: "column",
      alignItems: "center", justifyContent: "center", textAlign: "center", padding: 24 }}>
      <h1 style={{ fontSize: 18, fontWeight: 700, color: T.textPrimary, margin: "0 0 6px" }}>
        Polar wind explorer
      </h1>
      <div style={{ font: `500 13px ${T.mono}`, color: T.textBody2 }}>{text}</div>
      {children}
    </div>
  );
}

function useBreakpoint(query: string): boolean {
  const [match, setMatch] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const sync = () => setMatch(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, [query]);
  return match;
}

const headerLink: React.CSSProperties = {
  color: "inherit", textDecoration: "underline", textDecorationColor: "#b6bec7",
  textUnderlineOffset: 2,
};
const headerLogo: React.CSSProperties = {
  height: 13, width: 13, verticalAlign: -2, borderRadius: 2,
};

/** GitHub octocat mark, inline so no external fetch is needed. */
function GitHubMark() {
  return (
    <svg viewBox="0 0 16 16" width={12} height={12} fill="currentColor"
      style={{ verticalAlign: -1.5 }} aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}
