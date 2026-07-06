// Build-time asset prep: fetch Natural Earth 1:50m land (world-atlas package via
// unpkg), keep it whole (small), write to public/geo. The app clips per region
// via the projection's clipAngle/extent at render time.
import { writeFile, mkdir } from "node:fs/promises";

const LAND_URL = "https://unpkg.com/world-atlas@2.0.2/land-50m.json";
const res = await fetch(LAND_URL);
if (!res.ok) throw new Error(`fetch failed: ${res.status}`);
const topo = await res.json();
await mkdir(new URL("../public/geo/", import.meta.url), { recursive: true });
await writeFile(new URL("../public/geo/land-50m.json", import.meta.url), JSON.stringify(topo));
console.log("wrote public/geo/land-50m.json");
