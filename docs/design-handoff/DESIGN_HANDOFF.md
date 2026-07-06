# Handoff: Polar Wind Explorer

## Overview
An interactive dashboard for visualizing **historical monthly-mean wind direction and speed** over Greenland and Antarctica, across a range of altitudes. Two linked panels:

1. **Wind-rose map** — a stylized polar map with a wind rose at each of several stations, showing the prevailing wind *direction* and its *speed distribution* for the currently selected month + altitude. Users can also **click any empty point on the map to drop a custom rose** at that location.
2. **Vertical profile** — an altitude × month heatmap for whichever station is selected, showing mean speed (color) and direction (arrow) from the surface up to 20 km.

Global controls: **Region** (Greenland / Antarctica), **Month** (Jan–Dec), **Altitude** preset (10 / 12.5 / 15 / 17.5 / 20 km). Selecting a station drives the vertical profile.

> **This is the piece that must connect to the ERA5 pipeline.** The prototype runs on a synthetic wind model as a stand-in. Your job is to replace that model with real ERA5-derived monthly climatologies and wire the same numbers into the exact visual encodings described below. See **§ Data Integration Contract** — that is the most important section for you.

## About the Design Files
The files in this bundle are **design references created in HTML** — a working prototype showing the intended look and behavior. They are **not production code to ship directly.** Recreate these designs in the target codebase using its established framework, patterns, and libraries (React, Vue, D3, observable, plotly, matplotlib-in-notebook, etc.). If no environment exists yet, pick the most appropriate stack for an interactive scientific dashboard (a React + SVG/D3 or Plotly app is a natural fit) and implement there.

The prototype is authored as a "Design Component" (`.dc.html`) — a custom streaming-HTML format. **You do not need to run or replicate that runtime.** Treat the file as readable reference source: the `class Component extends DCLogic { renderVals() {...} }` block contains all the geometry, color, and layout math, and `React.createElement(...)` calls describe the SVG structure. Open it in a text editor to read the exact drawing code; ignore the `<x-dc>`/`support.js` scaffolding.

## Fidelity
**High-fidelity.** Colors, typography, spacing, layout, and interactions are final. Recreate the UI faithfully using the codebase's libraries. The only intentionally-placeholder part is the **wind data itself** (synthetic model → replace with ERA5).

---

## Data Integration Contract (READ FIRST)

The whole UI is driven by one function. In the prototype it is:

```js
windAt(x, y, altKm, monthIndex, center, hemisphere) -> { tx, ty, spd }
```

- `tx, ty` = the wind **flow vector** in screen/plot coordinates (see coordinate note below). `spd = hypot(tx, ty)` is the scalar speed in **m/s**.
- It is called once per rose (map) and once per heatmap cell (profile).

**Replace this synthetic function with a lookup into your ERA5 climatology.** Everything else in the UI stays the same. Concretely, you need a data structure that answers, for a given `(region, lat, lon, altitude, month)`:

| Quantity needed by UI | ERA5 source | Notes |
|---|---|---|
| **Mean speed** (scalar, m/s) | `sqrt(mean(u)² + mean(v)²)` or `mean(sqrt(u²+v²))` | Decide which; label it. Used for cell/petal **color**. |
| **Mean direction** | `atan2(mean(v), mean(u))` | Used for heatmap **arrows** and to orient rose petals. |
| **Directional frequency distribution** (for wind roses) | histogram of hourly wind direction into N sectors (default 12), per speed class | The rose needs the *distribution*, not just the mean vector — see § Wind Rose. The prototype fakes this from the mean vector; real roses must bin the hourly/6-hourly data. |
| **Speed-class split per sector** | frequency of {calm, moderate, strong} within each direction bin | drives the stacked colors in each petal |

**Altitude levels.** The prototype uses *height above ground* in km. Map presets: **10, 12.5, 15, 17.5, 20 km**. The vertical profile uses 13 levels from surface up: `20, 17.5, 15, 12.5, 10, 8, 6, 4, 2, 1, 0.5, 0.1, 0.01 km`. ERA5 is on pressure levels (or model levels); you will need to convert pressure levels → geometric height AGL (using geopotential height minus surface geopotential). If exact heights differ, update both the preset list and the profile level list to whatever levels your ERA5 extraction actually provides — keep them as simple arrays (they already are).

**Coordinate note.** The prototype works in an abstract SVG map space (y increases downward). When you plug in real geography, replace the stylized outlines with real coastlines (e.g. Natural Earth) and project station lat/lon into your map's coordinate system. The wind vector must be rotated into that same coordinate system: geographic (u = eastward, v = northward) → screen (x = east, y = **south**, i.e. `y_screen = -v_north`). The prototype's arrow/petal math assumes screen coordinates, so convert once at the boundary.

**Hemisphere / seasons.** Real data handles this for free (you're reading actual months). You can drop the synthetic `hemisphere` sign-flip logic entirely. Just be aware the design *expects* to show Antarctica's strong winds in JJA (SH winter) and Greenland's in DJF — verify your data reproduces that as a sanity check.

**Date ranges.** The prototype hardcodes "monthly climatology." The original requirement mentions *various date ranges*. Recommended extension: add a year-range control and compute the climatology over that range on the fly (or precompute per-decade). The month selector then picks the month-of-year within that range.

---

## Screens / Views

### Layout (overall)
- Centered app container, `max-width: 1180px`, padding `22px 24px 40px`, page background `#e7eaee`.
- **Header row** (flex, space-between, align-end): left = eyebrow + H1 title; right = data-source caption.
- **Controls card** (white card, see tokens): flex row, `gap: 28px`, wraps. Three groups left-to-right: Region, Month, Altitude. Each group = an uppercase mono label + a row of buttons (`gap: 5px`).
- **Body row** (flex, `gap: 18px`, wraps): left = map card `flex: 0 0 380px`; right = profile card `flex: 1 1 540px; min-width: 480px`. On narrow viewports the profile wraps below the map.

### View 1 — Wind-rose map (left card)
- **Purpose**: read prevailing wind direction + speed per location; select a station; drop custom locations.
- **Card**: white, radius `10px`, border `1px solid rgba(20,30,40,.1)`, shadow `0 1px 3px rgba(20,30,40,.06)`, inner padding `16px 18px 14px`.
- **Header**: H3 "Wind roses" + mono context string `"{Month} · {alt} km"` in muted gray.
- **Hint row**: "Click empty map to drop a rose · click a station for its profile". When ≥1 custom pin exists, a **"Clear pins (N)"** outline button appears at the right of this row (accent-colored).
- **Map SVG**: `width: 344px`, centered. Land polygon fill `#eef2f4`, stroke `#aeb8bf` `1.2`. Greenland viewBox `0 0 200 300`; Antarctica viewBox `0 0 260 245`. Cursor `crosshair` over the map.
- **Wind roses** (one per station): concentric guide circles (radius 22 outer stroke `#d3dae0`, mid at 0.5R stroke `#e2e7eb`), a center dot, and 12 petals (see § Wind Rose). Selected station gets an **accent ring** (radius 25, stroke accent `1.4`) and its label turns accent + bold. Custom pins have an accent center dot and a brownish label `#8a5a2a`.
- **Legend row**: three swatches — calm `#3b528b`, moderate `#21908c`, strong `#addc30` (the viridis 0.28 / 0.55 / 0.85 samples).
- Greenland shows a small N compass at top-right; Antarctica omits it (pole-centered).

### View 2 — Vertical profile (right card)
- **Purpose**: see how speed + direction vary with altitude and month at the selected station.
- **Header**: H3 `"Vertical profile — {station name}"` + mono `"surface → 20 km"`.
- **Caption**: "Rows = altitude, columns = month. Cell color = mean speed, arrow = direction. Highlighted cell = current selection."
- **Heatmap SVG**: viewBox `0 0 520 ~226`, `width: 100%`. Grid: 12 month columns × 13 altitude rows. Plot inset margins `{ l:44, t:8, r:8, b:18 }`; cell height `16`. Left labels = altitude (mono `7px`, `#48545e`), bottom labels = month initials `J F M A M J J A S O N D` (mono `6.5px`, selected month accent + bold).
- **Cells**: filled rect, color = `viridis(speed / 60)`. If arrows enabled, a white centered line + arrowhead (`opacity .92`) points in the flow direction.
- **Highlights**: the selected **month column** and selected **altitude row** are outlined with an accent rectangle, stroke `1.4`.
- **Legend row**: "slower" — viridis gradient bar (150px) — "faster (60 m/s)" — right: "↳ arrow = flow direction".

---

## Wind Rose (exact spec)
Standard meteorological wind rose. For each station:
- **Petal angular position** = compass direction the wind blows *from* (petals point toward the source direction).
- **Petal length (radius)** = frequency that wind comes from that direction. In the prototype the radial scale maxes at ~36% of observations (`RMAXF = 0.36`) mapped to the 22px outer ring; guide rings sit at 15% and 30% in the static concept file.
- **Color bands within a petal** = speed-class distribution *for that direction*. Three stacked classes, inner→outer: **calm** (viridis 0.28), **moderate** (0.55), **strong** (0.85), each separated by a thin white stroke.
- 12 sectors by default (tweakable to 8 or 16). Sector angular width ≈ 78% of the full slice (small gaps between petals).

**For real data:** compute, per direction sector, the fraction of observations in that sector (→ length) and, within it, the fraction in each speed class (→ color split). Suggested speed-class thresholds used in the design copy: **calm < 5 m/s, moderate 5–12, strong > 12** — but set these to whatever is meaningful for the altitude (upper-air winds are far faster; you may want per-altitude thresholds or a continuous colormap instead of 3 classes).

---

## Interactions & Behavior
- **Region buttons** → set region; **reset selected station to index 0**. Custom pins are tracked *per region* and persist while switching back and forth.
- **Month buttons** → set month; both panels recompute.
- **Altitude buttons** → set map altitude; the map roses recompute; the profile's highlighted **row** moves to match.
- **Click a station rose** → select it (`stopPropagation` so it doesn't also drop a pin); profile re-renders for that station; accent ring + label highlight update.
- **Click empty map** → convert click px → viewBox coords via `getBoundingClientRect` + viewBox size, push a `[x, y, "Custom N"]` station into the current region's custom list, and auto-select it.
- **Clear pins** → empty the current region's custom list, reset selection to station 0.
- No async loading states in the prototype (data is synchronous). With ERA5 you'll want a loading state on the map/profile while a month/altitude/region fetch resolves, and an empty/error state.
- Transitions: none currently; instantaneous re-render. Optional polish: cross-fade heatmap cells on month change.

## State Management
State object in the prototype:
```
{
  region: 'greenland' | 'antarctica',   // default 'greenland'
  month: 0..11,                          // default 2 (Mar)
  altKm: number (one of the presets),    // default 15
  station: integer index into (baseStations + customStations[region]),  // default 4
  custom: { greenland: [[x,y,name],...], antarctica: [[x,y,name],...] } // default empty
}
```
Derived each render: `allStations = baseStations[region].concat(custom[region])`. Everything else (map SVG, profile SVG, control button states) is a pure function of state + the wind lookup.

## Design Tokens
**Colors**
- Page bg `#e7eaee`; card bg `#ffffff`; card border `rgba(20,30,40,.1)`; card shadow `0 1px 3px rgba(20,30,40,.06)`.
- Text: primary `#12181d`; body `#48545e` / `#5b6873`; muted `#8a97a2` / `#9aa5ad`.
- Land fill `#eef2f4`; coastline `#aeb8bf`; guide circles `#d3dae0` / `#e2e7eb`.
- Accent (selection/highlights/custom) `#d9662a` (tweakable; alt options `#2a6fdb`, `#1f8a5b`). Custom-pin label `#8a5a2a`.
- **Speed colormap = viridis.** Stops used: `#440154 #472d7b #3b528b #2c728e #21908c #27ad81 #5cc863 #aadc32 #fde725`. Scale domain **0 → 60 m/s** (`SMAX = 60`) — revisit once you know real upper-air speed ranges.
- Rose speed-class colors: calm `#3b528b`-ish (viridis .28), moderate (viridis .55), strong (viridis .85).

**Typography**
- Sans: **IBM Plex Sans** (400/500/600/700). Mono: **IBM Plex Mono** (400/500/600) — used for all labels, numbers, axis ticks, buttons.
- H1 `23px/700`, letter-spacing `-.01em`. H3 `14px/600`. Body `~12px`. Eyebrow/labels mono `10.5–11px`, letter-spacing `.06–.08em`, uppercase. Axis text `6.5–7px` (in SVG units).

**Buttons** (segmented control)
- padding `6px 9px`, radius `6px`, border `1px solid #d3dae0`, bg `#fff`, text `#48545e`, mono `600 12px`, `white-space: nowrap`.
- Active: border + bg = accent, text `#fff`.

**Spacing**: card radius `10px`; control gaps `5px` (buttons) / `28px` (groups); body gap `18px`.

## Assets
- No image assets. All graphics are SVG generated from data. Fonts from Google Fonts (IBM Plex Sans + Mono).
- **You will add**: real coastline geometry for Greenland & Antarctica (e.g. Natural Earth 1:50m land) to replace the stylized outline polygons, and a projection for station lat/lon.

## Files
- `Greenland Wind Dashboard.dc.html` — the interactive dashboard (primary reference). Read the `renderVals()` method for all geometry/color/interaction logic.
- `Greenland Wind Viz (static concepts).dc.html` — earlier static exploration of four visualization concepts (wind-rose map, vector field, altitude×month heatmap, seasonal small-multiples). Useful if you want the **vector-field** or **seasonal small-multiple** views as additional tabs.

## Station reference (prototype placeholder locations)
Replace these abstract coords with real lat/lon. Greenland: Summit, Thule NW, Station Nord NE, Tasiilaq SE, Kangerlussuaq W, Narsarsuaq S. Antarctica: South Pole, Vostok, Dome C (Concordia), McMurdo, Casey, Mawson. These were chosen as recognizable, well-distributed stations — keep or swap for whatever your ERA5 extraction targets.
