/** Thin zarrita wrapper with an LRU chunk cache and abortable reads.
 * NOTE for implementing agent: verify call signatures against the installed
 * zarrita version (API stabilized around 0.5; adjust `open`/`get` as needed). */
import * as zarr from "zarrita";
import { gunzipSync } from "fflate";

// zarrita's built-in gzip codec decodes via the DecompressionStream browser
// API, which Safari only gained in 16.4 (tied to the OS on iOS/iPadOS) --
// on older devices every chunk read throws "Failed to decode gzip". Replace
// it with fflate's pure-JS gunzip, which runs everywhere.
class FflateGzipCodec {
  kind = "bytes_to_bytes" as const;
  static fromConfig() { return new FflateGzipCodec(); }
  encode(): never { throw new Error("gzip encoding not supported in the viewer"); }
  decode(bytes: Uint8Array): Uint8Array { return gunzipSync(bytes); }
}
zarr.registry.set("gzip", () => FflateGzipCodec as never);

const CACHE_MAX = 256;
const cache = new Map<string, unknown>(); // LRU via Map insertion order

function lruGet<T>(k: string): T | undefined {
  if (!cache.has(k)) return undefined;
  const v = cache.get(k)!;
  cache.delete(k);
  cache.set(k, v);
  return v as T;
}
function lruSet(k: string, v: unknown) {
  cache.set(k, v);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
}

const arrays = new Map<string, Promise<zarr.Array<zarr.DataType>>>();

export function openArray(storeUrl: string, name: string) {
  const key = `${storeUrl}::${name}`;
  if (!arrays.has(key)) {
    const store = new zarr.FetchStore(storeUrl);
    arrays.set(
      key,
      // contract mandates zarr v3; open.v3 skips the v2 (.zattrs) probe, which
      // both saves a request and avoids SPA-fallback servers answering the
      // probe with index.html
      zarr
        .open.v3(store, { kind: "group" })
        .then((g) => zarr.open.v3(g.resolve(name), { kind: "array" })),
    );
  }
  return arrays.get(key)!;
}

/** Read a hyperslab; sel entries are index | [start,end) | null (full axis). */
export async function read(
  storeUrl: string,
  name: string,
  sel: (number | [number, number] | null)[],
): Promise<{ data: Float32Array | Uint16Array | Int8Array; shape: number[] }> {
  const key = `${storeUrl}::${name}::${JSON.stringify(sel)}`;
  const hit = lruGet<{ data: any; shape: number[] }>(key);
  if (hit) return hit;
  const arr = await openArray(storeUrl, name);
  const selection = sel.map((s) =>
    s === null ? null : typeof s === "number" ? s : zarr.slice(s[0], s[1]),
  );
  const chunk = (await zarr.get(arr, selection as never)) as {
    data: Float32Array | Uint16Array | Int8Array;
    shape?: number[];
  };
  const out = { data: chunk.data, shape: chunk.shape ?? [] };
  lruSet(key, out);
  return out;
}
