import { T, btn, card, groupLabel } from "../tokens";
import { LEVELS_HPA, LEVELS_KM } from "../data/climatology";
import type { AppState, Region } from "../state";

const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

const kmLabel = (i: number) =>
  LEVELS_KM[i] >= 1 ? `${LEVELS_KM[i]} km` : `${Math.round(LEVELS_KM[i] * 1000)} m`;

export function ControlsCard(props: {
  state: AppState;
  years: number[];
  monthsAvailable?: boolean[];
  onRegion: (r: Region) => void;
  onMonth: (m: number) => void;
  onLevel: (levelIdx: number) => void;
  onYearRange: (r: [number, number]) => void;
}) {
  const { state, years } = props;
  const avail = props.monthsAvailable ?? Array(12).fill(true);
  return (
    <div style={{ ...card, padding: "16px 18px", display: "flex", flexDirection: "column",
      gap: 14, marginBottom: 18 }}>
      {/* row 1: region + altitude (first column fixed so the slider's left
          edge lines up with the month buttons in row 2) */}
      <div style={{ display: "flex", gap: 28, flexWrap: "wrap", alignItems: "flex-start" }}>
        <div style={{ flex: "0 0 200px" }}>
          <div style={groupLabel}>Region</div>
          <div style={{ display: "flex", gap: 5 }}>
            {(["greenland", "antarctica"] as Region[]).map((r) => (
              <button key={r} style={btn(state.region === r)} onClick={() => props.onRegion(r)}>
                {r === "greenland" ? "Greenland" : "Antarctica"}
              </button>
            ))}
          </div>
        </div>
        <div>
          <div style={groupLabel}>Altitude</div>
          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
            <input type="range" min={0} max={LEVELS_KM.length - 1} step={1}
              value={state.levelIdx}
              onChange={(e) => props.onLevel(+e.target.value)}
              style={{ width: "clamp(140px, 45vw, 230px)", accentColor: T.accent, marginLeft: -1 }} />
            <span style={{ font: `600 12px ${T.mono}`, color: T.textBody, whiteSpace: "nowrap" }}>
              {kmLabel(state.levelIdx)}
              <span style={{ color: T.textMuted2, fontWeight: 400 }}>
                {" "}· {LEVELS_HPA[state.levelIdx]} hPa
              </span>
            </span>
          </div>
        </div>
      </div>
      {/* row 2: years + months */}
      <div style={{ display: "flex", gap: 28, flexWrap: "wrap", alignItems: "flex-start" }}>
        {years.length > 1 && (
          <div style={{ flex: "0 0 200px" }}>
            <div style={groupLabel}>Years</div>
            <div style={{ display: "flex", gap: 5, alignItems: "center", font: `600 12px ${T.mono}`, color: T.textBody }}>
              <select value={state.yearRange[0]}
                onChange={(e) => props.onYearRange([+e.target.value, Math.max(+e.target.value, state.yearRange[1])])}
                style={btn(false)}>
                {years.map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
              <span style={{ color: T.textMuted }}>–</span>
              <select value={state.yearRange[1]}
                onChange={(e) => props.onYearRange([Math.min(state.yearRange[0], +e.target.value), +e.target.value])}
                style={btn(false)}>
                {years.map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
            </div>
          </div>
        )}
        <div>
          <div style={groupLabel}>Month</div>
          <div style={{ display: "flex", gap: 5, flexWrap: "wrap", maxWidth: 560 }}>
            {MON.map((nm, i) => (
              <button key={nm} disabled={!avail[i]}
                title={avail[i] ? undefined : "no data: outside this region's seasonal window"}
                style={{ ...btn(i === state.month),
                  ...(avail[i] ? {} : { opacity: 0.35, cursor: "not-allowed" }) }}
                onClick={() => avail[i] && props.onMonth(i)}>{nm}</button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export const monthName = (m: number) => MON[m];
