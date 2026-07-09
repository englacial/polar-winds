/** Large rendering of the selected station's wind rose (same geometry and
 * orientation as the map glyphs -- map-projection frame with a red true-north
 * line -- just scaled up), for the current month/level/year range. */
import { useEffect, useMemo, useState } from "react";
import { T } from "../tokens";
import { makeView, safeLat, vectorToScreen } from "../geo/projection";
import { RoseGlyph } from "./RoseGlyph";
import type { CellWind, Climatology } from "../data/climatology";
import type { AppState } from "../state";
import type { StationDef } from "./WindRoseMap";

export function SelectedRose(props: {
  state: AppState; station: StationDef; clim: Climatology; levelIdx: number;
}) {
  const { state, station, clim } = props;
  const [wind, setWind] = useState<CellWind | null>(null);
  const [below, setBelow] = useState(false);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const view = useMemo(() => makeView(state.region), [state.region]);
  const northAngle = useMemo(() => {
    const [nx, ny] = vectorToScreen(view.projection, station.lon, safeLat(station.lat), 0, 1);
    return Math.atan2(ny, nx);
  }, [view, station.lon, station.lat]);

  useEffect(() => {
    let cancelled = false;
    setStatus("loading");
    clim.cell(state.region, station.lat, station.lon, props.levelIdx,
              state.month, state.yearRange)
      .then((w) => { if (!cancelled) { setWind(w); setStatus("ready"); } })
      .catch(() => { if (!cancelled) { setWind(null); setStatus("error"); } });
    clim.belowSurface(state.region, station.lat, station.lon)
      .then((b) => { if (!cancelled) setBelow(b[props.levelIdx] === true); })
      .catch(() => { if (!cancelled) setBelow(false); });
    return () => { cancelled = true; };
  }, [state.region, station.lat, station.lon, props.levelIdx, state.month,
      state.yearRange, clim]);

  const empty = !wind?.rose || wind.rose.freqs.every((f) => f === 0);

  return (
    <div style={{ position: "relative", display: "flex", justifyContent: "center" }}>
      <svg viewBox="0 0 64 58" width={260} style={{ display: "block", opacity: below ? 0.45 : 1 }}>
        <RoseGlyph cx={32} cy={29} name=""
          freqs={wind?.rose?.freqs ?? new Array(clim.sectors).fill(0)}
          classFractions={wind?.rose?.classFractions ??
            new Array(clim.sectors).fill(new Array(clim.speedClasses).fill(0))}
          selected={false} isCustom={false} northAngle={northAngle}
          onSelect={() => {}} />
      </svg>
      {status === "ready" && empty && !below && (
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center",
          justifyContent: "center", font: `500 10.5px ${T.mono}`, color: T.textBody2 }}>
          No samples for this month.
        </div>
      )}
      {below && (
        <div style={{ position: "absolute", left: 0, bottom: 0, right: 0, textAlign: "center",
          font: `600 10px ${T.mono}`, color: T.textBody2 }}>
          ⚠ this level is below the terrain surface here — extrapolated data
        </div>
      )}
      {status === "error" && (
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center",
          justifyContent: "center", font: `500 10.5px ${T.mono}`, color: T.textBody2 }}>
          Couldn't load the rose.
        </div>
      )}
    </div>
  );
}
