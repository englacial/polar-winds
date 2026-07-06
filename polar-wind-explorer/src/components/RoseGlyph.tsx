/** Wind rose glyph -- geometry ported from the design reference (R=22, petal
 * angular width 0.78 of slice, RMAXF frequency cap, guide rings at 10% and
 * 25% sample share, stacked speed-class bands with white hairlines). Petals point toward the
 * compass direction the wind blows FROM, drawn in the MAP-PROJECTION frame:
 * sector 0's centerline follows `northAngle` (the local screen direction of
 * true north), marked by a thin red line to the outer ring. */
import { T } from "../tokens";
import { ROSE_COLORS } from "../viridis";

const R = 22;
const RMAXF = 0.36;

/** True-north indicator color (rose north lines + profile rosette). */
export const NORTH_COLOR = "#c93a3a";

const pt = (cx: number, cy: number, r: number, a: number) =>
  [cx + r * Math.cos(a), cy + r * Math.sin(a)] as const;

function sectorPath(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number) {
  const [x0, y0] = pt(cx, cy, r1, a0), [x1, y1] = pt(cx, cy, r1, a1);
  const [x2, y2] = pt(cx, cy, r0, a1), [x3, y3] = pt(cx, cy, r0, a0);
  return `M${x0},${y0} A${r1},${r1} 0 0 1 ${x1},${y1} L${x2},${y2} A${r0},${r0} 0 0 0 ${x3},${y3} Z`;
}

export function RoseGlyph(props: {
  cx: number; cy: number; name: string;
  freqs: number[]; classFractions: number[][];
  selected: boolean; isCustom: boolean; labelAbove?: boolean;
  /** screen angle (radians) of true north at this location; default straight up */
  northAngle?: number;
  onSelect: () => void;
}) {
  const { cx, cy, freqs, classFractions } = props;
  const na = props.northAngle ?? -Math.PI / 2;
  const N = freqs.length;
  const petals: JSX.Element[] = [];
  for (let k = 0; k < N; k++) {
    // sector k is compass bearing k*360/N (FROM); bearings increase clockwise,
    // which on screen (y down) means increasing angle from the north direction
    const a = na + (k * 2 * Math.PI) / N;
    const a0 = a - (Math.PI / N) * 0.78, a1 = a + (Math.PI / N) * 0.78;
    const tot = R * Math.min(1, freqs[k] / RMAXF);
    let r0 = 0;
    classFractions[k].forEach((fr, b) => {
      const r1 = r0 + tot * fr;
      if (r1 - r0 > 0.05)
        petals.push(
          <path key={`${k}_${b}`} d={sectorPath(cx, cy, r0, r1, a0, a1)}
            fill={ROSE_COLORS[b]} stroke="#fff" strokeWidth={0.25} />,
        );
      r0 = r1;
    });
  }
  const ly = props.labelAbove ? cy - R - 4 : cy + R + 7;
  return (
    <g data-glyph onClick={(e) => { e.stopPropagation(); props.onSelect(); }} style={{ cursor: "pointer" }}>
      <circle cx={cx} cy={cy} r={R + 4} fill="transparent" />
      {/* guide rings at 25% and 10% sample share (petals cap at RMAXF=36%) */}
      <circle cx={cx} cy={cy} r={R * (0.25 / RMAXF)} fill="none" stroke={T.guideOuter} strokeWidth={0.5} />
      <circle cx={cx} cy={cy} r={R * (0.10 / RMAXF)} fill="none" stroke={T.guideInner} strokeWidth={0.5} />
      {props.selected && <circle cx={cx} cy={cy} r={R + 3} fill="none" stroke={T.accent} strokeWidth={1.4} />}
      <circle cx={cx} cy={cy} r={1.4} fill={props.isCustom ? T.accent : T.stationLabel} />
      {petals}
      <line x1={cx} y1={cy} x2={cx + R * (0.25 / RMAXF) * Math.cos(na)} y2={cy + R * (0.25 / RMAXF) * Math.sin(na)}
        stroke={NORTH_COLOR} strokeWidth={0.6} opacity={0.85} />
      <text x={cx} y={ly} textAnchor="middle" fontSize={4.7}
        fontWeight={props.selected ? 700 : 600}
        fill={props.selected ? T.accent : props.isCustom ? T.customLabel : T.stationLabel}
        fontFamily={T.mono}>
        {props.name}
      </text>
    </g>
  );
}
