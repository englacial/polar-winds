import { describe, expect, it } from "vitest";
import { syntheticCell, syntheticRose } from "../data/synthetic";

describe("synthetic rose", () => {
  it("frequencies normalize and classes sum to 1", () => {
    const w = syntheticCell("antarctica", -77.85, 166.67, 15, 6); // McMurdo, July, 15 km
    const r = syntheticRose(w.u, w.v, 12);
    expect(r.freqs.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    r.classFractions.forEach((c) => {
      expect(c).toHaveLength(5);
      expect(c.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    });
  });
  it("peak sector matches the FROM bearing of the mean vector", () => {
    const w = syntheticCell("greenland", 72.58, -38.46, 15, 0); // Summit, Jan
    const r = syntheticRose(w.u, w.v, 12);
    const peak = r.freqs.indexOf(Math.max(...r.freqs));
    const fromBearing = ((Math.atan2(-w.u, -w.v) * 180) / Math.PI + 360) % 360; // compass FROM
    const sectorBearing = peak * 30;
    const diff = Math.min(Math.abs(fromBearing - sectorBearing), 360 - Math.abs(fromBearing - sectorBearing));
    expect(diff).toBeLessThanOrEqual(30);
  });
});
