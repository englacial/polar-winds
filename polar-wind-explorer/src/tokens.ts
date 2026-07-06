/** Design tokens -- ported verbatim from the design handoff (high fidelity, final). */
export const T = {
  accent: "#d9662a",
  pageBg: "#e7eaee",
  cardBg: "#ffffff",
  cardBorder: "rgba(20,30,40,.1)",
  cardShadow: "0 1px 3px rgba(20,30,40,.06)",
  textPrimary: "#12181d",
  textBody: "#48545e",
  textBody2: "#5b6873",
  textMuted: "#8a97a2",
  textMuted2: "#9aa5ad",
  landFill: "#eef2f4",
  coastline: "#aeb8bf",
  guideOuter: "#d3dae0",
  guideInner: "#e2e7eb",
  customLabel: "#8a5a2a",
  stationLabel: "#37424b",
  mono: "'IBM Plex Mono', monospace",
  sans: "'IBM Plex Sans', system-ui, sans-serif",
} as const;

export const card: React.CSSProperties = {
  background: T.cardBg,
  border: `1px solid ${T.cardBorder}`,
  borderRadius: 10,
  boxShadow: T.cardShadow,
  overflow: "hidden",
};

export const btn = (active: boolean): React.CSSProperties => ({
  padding: "6px 9px",
  borderRadius: 6,
  border: `1px solid ${active ? T.accent : T.guideOuter}`,
  background: active ? T.accent : "#fff",
  color: active ? "#fff" : T.textBody,
  font: `600 12px ${T.mono}`,
  cursor: "pointer",
  outline: "none",
  whiteSpace: "nowrap",
});

export const groupLabel: React.CSSProperties = {
  font: `600 10.5px ${T.mono}`,
  letterSpacing: ".06em",
  color: T.textMuted,
  textTransform: "uppercase",
  marginBottom: 8,
};
