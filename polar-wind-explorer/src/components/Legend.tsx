import { T } from "../tokens";
import { ROSE_COLORS, ROSE_CLASS_LABELS, classLabels } from "../viridis";

export function RoseLegend({ edges }: { edges?: number[] }) {
  const labels = edges ? classLabels(edges) : ROSE_CLASS_LABELS;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10,
      font: `10.5px ${T.mono}`, color: T.textBody2, flexWrap: "wrap" }}>
      {ROSE_COLORS.map((c, i) => (
        <span key={i} style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <span style={{ width: 10, height: 10, borderRadius: 2, background: c, display: "inline-block" }} />
          {labels[i]}
        </span>
      ))}
    </div>
  );
}

const CLAMP_CHOICES = [10, 15, 20, 30, 45, 60, 90];

export function SpeedLegend({ smax, compact, mode, onMode, label }: {
  smax: number; compact?: boolean;
  /** "auto" = tiered from the displayed data; a number = user-fixed clamp */
  mode?: "auto" | number;
  onMode?: (m: "auto" | number) => void;
  /** what the color encodes; defaults to "mean speed" */
  label?: string;
}) {
  // compact fits the narrow map card: fewer ticks, short caption, no north note
  const step = compact ? smax / 3 : smax > 40 ? 10 : 5;
  const ticks = Array.from({ length: Math.floor(smax / step) + 1 },
    (_, i) => Math.round(i * step));
  return (
    <div style={{ display: "flex", alignItems: "flex-start", gap: 10, marginTop: 10,
      font: `11px ${T.mono}`, color: T.textBody2, flexWrap: "wrap" }}>
      <span style={{ whiteSpace: "nowrap" }}>{label ?? "mean speed"}</span>
      <div style={{ width: compact ? 120 : 190, flex: "0 0 auto" }}>
        <div style={{ height: 9, borderRadius: 2,
          background: "linear-gradient(90deg,#440154,#3b528b,#21908c,#5cc863,#fde725)" }} />
        <div style={{ position: "relative", height: 13 }}>
          {ticks.map((t) => (
            <span key={t} style={{ position: "absolute",
              left: `${(t / smax) * 100}%`,
              transform: t === 0 ? "none" : t === smax ? "translateX(-100%)" : "translateX(-50%)",
              fontSize: 9, color: T.textMuted2 }}>{t}</span>
          ))}
        </div>
      </div>
      <span style={{ whiteSpace: compact ? "nowrap" : undefined }}>
        {compact ? `m/s (${Math.round(smax)}+ clamps)`
          : `m/s (values above ${Math.round(smax)} clamp)`}
      </span>
      {onMode && (
        <label style={{ display: "flex", alignItems: "center", gap: 4, whiteSpace: "nowrap" }}>
          <span style={{ color: T.textMuted2, fontSize: 9.5 }}>max</span>
          <select value={mode === "auto" || mode === undefined ? "auto" : String(mode)}
            onChange={(e) => onMode(e.target.value === "auto" ? "auto" : +e.target.value)}
            style={{ font: `600 9.5px ${T.mono}`, color: T.textBody, background: "#fff",
              border: `1px solid ${T.guideOuter}`, borderRadius: 4, padding: "1px 2px" }}>
            <option value="auto">auto</option>
            {CLAMP_CHOICES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
      )}
      {!compact && (
        <span style={{ marginLeft: "auto", color: T.textMuted2 }}>
          ↳ arrow = flow direction (map frame) · red line = true north</span>
      )}
    </div>
  );
}
