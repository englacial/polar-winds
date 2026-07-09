/** Regression test for the Safari < 16.4 data-loading failure: zarrita's
 * default gzip codec decodes via the DecompressionStream browser API, which
 * old Safari lacks entirely. src/data/zarr.ts replaces the registry entry
 * with a pure-JS (fflate) codec; this test asserts a REAL gzip chunk (the
 * fixture below was compressed by Python's gzip, like the pipeline's stores)
 * still decodes with the API removed, exactly as on an old iPad. */
import { describe, expect, it } from "vitest";
import * as zarr from "zarrita";
import "../data/zarr"; // side effect: registers the fflate-backed gzip codec

// gzip.compress(bytes(range(256)) * 4, 5) from CPython
const ZIPPED = new Uint8Array([31,139,8,0,88,48,79,106,0,255,99,96,100,98,102,97,101,99,231,224,228,226,230,225,229,227,23,16,20,18,22,17,21,19,151,144,148,146,150,145,149,147,87,80,84,82,86,81,85,83,215,208,212,210,214,209,213,211,55,48,52,50,54,49,53,51,183,176,180,178,182,177,181,179,119,112,116,114,118,113,117,115,247,240,244,242,246,241,245,243,15,8,12,10,14,9,13,11,143,136,140,138,142,137,141,139,79,72,76,74,78,73,77,75,207,200,204,202,206,201,205,203,47,40,44,42,46,41,45,43,175,168,172,170,174,169,173,171,111,104,108,106,110,105,109,107,239,232,236,234,238,233,237,235,159,48,113,210,228,41,83,167,77,159,49,115,214,236,57,115,231,205,95,176,112,209,226,37,75,151,45,95,177,114,213,234,53,107,215,173,223,176,113,211,230,45,91,183,109,223,177,115,215,238,61,123,247,237,63,112,240,208,225,35,71,143,29,63,113,242,212,233,51,103,207,157,191,112,241,210,229,43,87,175,93,191,113,243,214,237,59,119,239,221,127,240,240,209,227,39,79,159,61,127,241,242,213,235,55,111,223,189,255,240,241,211,231,47,95,191,125,255,241,243,215,239,63,127,255,253,103,24,245,255,168,255,71,176,255,1,38,76,11,183,0,4,0,0]);
const PAYLOAD = new Uint8Array(1024).map((_, i) => i % 256);

describe("gzip codec without DecompressionStream (Safari < 16.4)", () => {
  it("decodes a Python-gzipped chunk with the browser API absent", async () => {
    const g = globalThis as { DecompressionStream?: unknown };
    const saved = g.DecompressionStream;
    delete g.DecompressionStream; // simulate old Safari: the API does not exist
    try {
      expect(g.DecompressionStream).toBeUndefined();
      const entry = (await zarr.registry.get("gzip")!()) as unknown as {
        fromConfig(cfg: unknown): { decode(b: Uint8Array): Uint8Array | Promise<Uint8Array> };
      };
      const codec = entry.fromConfig({ level: 5 });
      const out = new Uint8Array(await codec.decode(ZIPPED));
      expect(out).toEqual(PAYLOAD);
    } finally {
      g.DecompressionStream = saved;
    }
  });
});
