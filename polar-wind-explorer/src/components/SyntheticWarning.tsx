/** Unmissable banner shown whenever the plots are backed by the built-in
 * synthetic model instead of real ERA5 data. That happens in two ways: while
 * the manifest is still loading (panels render synthetic placeholders in the
 * meantime) and when no manifest is configured or it failed to load. Both
 * must be labeled -- a reader should never mistake synthetic values for real
 * ones, whatever the reason they're on screen. */
import { T } from "../tokens";
import type { Manifest } from "../data/contract";

export function SyntheticWarning({ manifest }: {
  manifest: Manifest | null | "loading";
}) {
  if (manifest !== null && manifest !== "loading") return null;
  const loading = manifest === "loading";
  return (
    <div role="alert" style={{ display: "flex", alignItems: "center", gap: 14,
      background: "#fef3c7", border: "2px solid #d97706", borderRadius: 10,
      padding: "12px 16px", marginBottom: 16 }}>
      <span aria-hidden="true" style={{ fontSize: 26, lineHeight: 1 }}>⚠️</span>
      <div>
        <div style={{ font: `700 13.5px ${T.mono}`, color: "#92400e",
          letterSpacing: ".05em" }}>
          {loading ? "DATA LOADING: SHOWING SYNTHETIC DATA"
            : "DATA LOAD ERROR: USING SYNTHETIC DATA"}
        </div>
        <div style={{ font: `400 12.5px ${T.sans}`, color: "#78350f",
          marginTop: 3, lineHeight: 1.45 }}>
          {loading
            ? "The real climatology is still loading. Until it arrives, the " +
              "values displayed are synthetic."
            : "The real climatology could not be loaded! (No data manifest " +
              "is configured or reachable.) The values displayed are " +
              "synthetic. This mode is for development use only!"}
        </div>
      </div>
    </div>
  );
}
