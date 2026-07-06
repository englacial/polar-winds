import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  base: "./", // static hosting anywhere (GitHub Pages / GCS website)
  // no client-side routing, so disable the SPA history fallback: missing files
  // (e.g. zarr fill-value chunks the pipeline legitimately omits) must 404,
  // not return index.html -- zarrita relies on the 404 to apply fill values
  appType: "mpa",
});
