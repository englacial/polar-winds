/** The synthetic-data banner must appear WHENEVER synthetic values are on
 * screen -- both while the manifest is still loading (panels render synthetic
 * placeholders in the meantime) and when the manifest is missing or failed to
 * load -- and must be absent once a real manifest is active. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SyntheticWarning } from "../components/SyntheticWarning";
import type { Manifest } from "../data/contract";

const realManifest = {
  schema: "test", schema_major: 1, conventions: {}, stations: {},
  stores: {}, viz: { sectors: 12, speed_classes: 5 },
} as Manifest;

describe("synthetic-data warning banner", () => {
  it("shows while the manifest is loading (synthetic placeholders render)", () => {
    const html = renderToStaticMarkup(<SyntheticWarning manifest="loading" />);
    expect(html).toContain("SYNTHETIC DATA");
    expect(html).toContain('role="alert"');
  });

  it("shows when no manifest is configured or it failed to load", () => {
    const html = renderToStaticMarkup(<SyntheticWarning manifest={null} />);
    expect(html).toContain("SYNTHETIC DATA");
    expect(html).toContain('role="alert"');
  });

  it("is absent when a real manifest is active", () => {
    expect(renderToStaticMarkup(<SyntheticWarning manifest={realManifest} />)).toBe("");
  });
});
