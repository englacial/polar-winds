/** Manifest loading + typed handles. The manifest is the ONLY source of store
 * paths (Data Contract) -- never hard-code gs paths in components. */

export interface StoreEntry {
  path: string;
  dims?: Record<string, number>;
  status?: string;
}
export interface Manifest {
  schema: string;
  schema_major: number;
  conventions: Record<string, string>;
  stations: Record<string, { name: string; lat: number; lon: number }[]>;
  years?: number[];
  stores: Record<string, StoreEntry>;
  viz: { sectors: number; speed_classes: number;
         speed_class_edges_mps?: number[] | null };
}

const MANIFEST_URL =
  import.meta.env.VITE_MANIFEST_URL ??
  ""; // empty -> app runs on the synthetic provider (design-parity mode)

/** Build-time gate for the synthetic fallback. When a manifest URL is baked
 * into the bundle (every production deploy sets VITE_MANIFEST_URL), this
 * folds to `false` as a compile-time constant: the synthetic branches become
 * dead code and src/data/synthetic.ts is tree-shaken out of the bundle
 * entirely, so synthetic values CANNOT appear on the production site -- a
 * manifest failure there shows an error screen instead. The deploy workflow
 * greps the built assets for SYNTHETIC_MODEL_ID to enforce this. */
export const SYNTHETIC_ALLOWED = !MANIFEST_URL;

export async function loadManifest(): Promise<Manifest | null> {
  if (!MANIFEST_URL) return null;
  const res = await fetch(MANIFEST_URL);
  if (!res.ok) throw new Error(`manifest fetch failed: ${res.status}`);
  const m = (await res.json()) as Manifest;
  if (m.schema_major !== 1) throw new Error(`unsupported schema ${m.schema_major}`);
  return m;
}

// zarrita needs absolute URLs; resolve a relative base (e.g. "/preview-data/")
// against the page origin so local previews work from any host
const rawBase = import.meta.env.VITE_STORE_BASE_URL ?? "https://storage.googleapis.com/";
const STORE_BASE_URL = new URL(
  rawBase,
  typeof window !== "undefined" ? window.location.origin : undefined,
).toString();

export const httpsUrl = (gcsPath: string) => `${STORE_BASE_URL}${gcsPath}`;
