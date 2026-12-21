---
title: World map (Globe)
nav_order: 24
---

# World map

The **World map** tab (called Globe before December 2026) shows the whole earth as a 3D map. The ground is streamed from open map data as you look around: from space only continents, seas and borders, more detail as you come down - roads, rivers, lakes and towns, and the buildings standing in the streets. Put heat on it from any file of coordinates (latitude and longitude, MGRS, UTM), or from loaded data that knows where on the earth it is.

## Use it

1. Press **World map** in the bar at the top of the side panel (or `Ctrl+Shift+6`).
2. Move around - the same keys and mouse as the other tabs' map views ([keyboard reference](keyboard-reference.md#world-map-tab)):
   - **Drag** (or middle-drag) moves the earth under the pointer; `W` `A` `S` `D` or the arrows move it while held.
   - **Scroll** zooms to where the pointer is; `Space` or `E` goes up, `Q` down, `=` and `-` zoom; **double-click** flies closer there.
   - **Right-drag** (or `Shift`+drag) turns and tilts the view; held, `Shift+W`/`Shift+S` tilt and `Shift+A`/`Shift+D` turn.
   - `O` looks straight down with north up (2D), `I` tilts into the 3D view, `R` turns north up at the look's tilt, `F` flies to the heat, `Shift+F` shows the whole earth.
   - The **tilt control** at the top right of the view does the same by mouse: **2D** / **3D**, a slider for how far (0° looks straight down, up to 80°) and a compass that turns north back up.
3. **Tilt and height.** The view tips fully (up to 80°) anywhere from a country's height (about 600 km) down to the street, and less and less above that, until from space (about 8,000 km and up) it looks straight down. The change is smooth, with no height at which tilting stops. The tilt you set is kept while you zoom: zooming out flattens the view, coming back down tips it back again. With **3D buildings** or **Terrain** the view starts tilted (55°), so it tips into 3D on the way down from space; switching from **Map** to one of them tilts it too. Going to a place keeps the tilt.
4. **Go to a place**: type it and press **Go**. Any of these work:

   | Form | Example |
   |---|---|
   | Decimal degrees | `48.8566, 2.3522` · `48.8566 N 2.3522 E` · `-33.87 151.21` |
   | Degrees, minutes (and seconds) | `48°51'24"N 2°21'08"E` · `48 51 24 N 2 21 8 E` · `48°51.4'N 2°21.1'E` |
   | MGRS, any precision | `31U DQ 52 11` · `31UDQ5251411932` · `18S UJ 23487 06483` |
   | UTM with its band letter | `31U 452514 5411932` |

   Longitude first (`151.21, -33.87`) is understood only when the first number cannot be a latitude. A comma as the decimal sign works when a semicolon separates the two (`48,85; 2,35`).
5. The top left shows where the camera looks (degrees and MGRS) and how high it is; while map pieces load it says how many.

## How the ground looks

| Look | What is drawn |
|---|---|
| **Map** | A flat map: land cover, water, roads, railways, airfields, borders. No heights, no buildings. Nothing about heights is downloaded. |
| **3D buildings** | The flat map with the buildings standing on it, at their mapped height. |
| **Terrain** | Hills and mountains at their real height, with the buildings. |

**Satellite pictures** lays the satellite mosaic (and, in the US and France, the national aerial photos) over the ground instead of the map colours; roads, borders and buildings stay on top. **Detail** (Low, Normal, High) says how fine the ground must be before it is good enough: Low loads less and draws less, High is sharper further away.

### What shows at which height

The globe is a quadtree of map tiles. A tile is split into four finer ones while its grid would look coarser than a few pixels on screen (about 11 pixels a grid cell at Normal, 20 at Low, 6 at High), so detail follows the camera:

| Camera height | Tiles | What you see |
|---|---|---|
| Space (thousands of km) | zoom 2 to 4, a few dozen | continents, seas, country borders, continent and country names |
| A country (several hundred km) | zoom 5 to 8 | coasts, lakes, motorways, states and provinces, big cities |
| A region (tens of km) | zoom 9 to 12 | every road class, rivers, airfields, towns |
| A town (a few km) | zoom 13 to 15 | streets, buildings, runways with markings, villages |

Tiles behind the horizon or outside the view are never loaded. While a tile loads, the nearest coarser one already there stands in, so the view fills at once and sharpens; the bare globe (sea blue, ice caps beyond 85°) shows only where nothing has loaded yet.

## Heat on the map

Open the **Heat on the map** section:

- **Open a file of places…** reads
  - a table (comma, semicolon or tab separated) whose first row names the columns: `lat`/`latitude` and `lon`/`lng`/`longitude`, or one column `mgrs`, `utm`, `position` or `coordinates` holding places in any of the forms above; optionally a `weight` or `value` column (a row counts that much) and an `alt`/`height` column (metres);
  - GeoJSON with `Point` or `MultiPoint` features (a `weight` or `value` property weighs them), or a JSON list of records with the same field names.

  You can also drop the file on the globe.
- **Use the loaded data** puts every row of the loaded data on the globe, when the data says where on the earth it is: a Tacview recording, or a table from the [Watcher](https://github.com/Holdi601/3DHeat-Watcher) (DCS, MSFS, X-Plane, IL-2) - see [World backdrop](world-backdrop.md#where-the-data-is-the-geographic-reference). DCS data is placed through its theatre's own projection.

The panel says how many heat points were made from how many rows. Rows closer than about a metre to each other become one point with their weights added; rows whose place cannot be read are counted and left out.

- **Spot size** is how far each place spreads its heat on the ground (metres). It starts at a size that suits the data's spread (about a two-hundredth of it); **Spot size to fit the data** goes back to that.
- **Strength** makes the whole heat hotter or cooler; **See-through** sets how much of the ground shows through.

The colours mean the same at every zoom: the hottest place on the earth is the top of the scale, worked out once for the spot size, so zooming in or out changes how large a hot spot looks, never how hot it reads. Far out, where a spot would be smaller than a pixel and a half, it is drawn that large and correspondingly fainter, so nothing vanishes between pixels and the total heat stays the same.

Heat points keep their height: data from aircraft floats at the aircraft's altitude. The heat is drawn over the ground, not hidden by hills or buildings in front of it.

## Sources and their terms

The globe uses the same open sources, the same tile cache and the same limits as the [world backdrop](world-backdrop.md). Their licences and how 3DHeat stays inside them are listed under [World backdrop: sources and terms](world-backdrop-sources.md).

| What | Source |
|---|---|
| Roads, railways, water, land cover, borders, buildings, names | [OpenFreeMap](https://openfreemap.org) vector tiles (OpenMapTiles schema) from [OpenStreetMap](https://www.openstreetmap.org/copyright) |
| Heights | [Mapterhorn](https://mapterhorn.com) (Copernicus GLO-30 and national surveys); the AWS Terrain Tiles if it cannot be reached |
| Satellite pictures (optional) | [EOX Sentinel-2 cloudless](https://cloudless.eox.at) 2016; USGS National Map orthoimagery over the US, IGN BD ORTHO over France |
| Runways | [OurAirports](https://ourairports.com/data/) (public domain) |

- Tiles are downloaded only while the globe is open and only for what the camera shows; four tiles at a time are in hand, so no server sees more than four requests from it at once. Re-checked on 12 December 2026: OpenFreeMap's terms are written for apps and websites that show its maps (the limits on automated collection are about bulk downloads, which the globe does not make); Mapterhorn publishes its tile endpoint without a usage policy and asks for credit.
- Everything downloaded stays in this browser's tile cache (2 GB, oldest first out), so a place seen once loads again without the network.
- The credit for what is drawn is always at the bottom right of the view, linked to each source's attribution page, so screenshots and videos carry it.
- No key is needed and none is stored. Photorealistic 3D city tiles (Google, Cesium ion) would need the user's own key and are not offered yet.

## Why "World map"

The tab was called **Globe**. In use it is a map - you look at streets, coasts and buildings far more than at a ball in space - and users read "Globe" as something else than the map they saw (user test 2026-12-20). **World map** says what it is for a first-time user: the map of the whole world; the icon (the earth seen a little from above, its parallels bowed) and the tooltip ("The whole earth as a 3D map...") say that it is 3D. The tab row marks exactly one tab: the keyboard focus moves with the open tab, and a focused tab that is not open shows only a thin dashed ring, never the open tab's fill.

## Accuracy and smoothness

- Positions are worked out in double precision on the CPU. Each tile's vertices are small offsets from the tile's own centre, and each tile is drawn with its centre minus the camera's position computed in double; heat points carry their position as a high and a low float, put together relative to the camera on the GPU. A building at street level is placed to well under a millimetre anywhere on the earth - plain 32-bit positions would be off by decimetres and jitter as the camera moves.
- Depth is logarithmic, so a wall a few metres away and the mountains on the horizon never fight over the same depth.
- The globe draws only when something changed (the camera moved, a tile arrived, a setting changed). Tiles are built in a background worker; at most about 6 MB of finished tiles are taken up to the GPU per frame, so a burst of arrivals is spread over frames. Nothing is read back from the GPU.
- Built tiles are kept up to 500 MB, the least recently drawn given back first. A tile's height range is remembered after the tile is given back, so which tiles are chosen never changes because a coarse tile left the budget (tilted over a city at High detail that once made the view swap between sharp and coarse without ever finishing).
- The national orthophoto servers (IGN, USGS) are asked at most six pictures at a time; a picture that has not come within 8 seconds fails, and for the next minute the tile takes the Sentinel-2 mosaic instead, so a slow server never leaves the ground waiting.

Measured with `node tools/probe-globe.mjs` (headless Chromium, real GPU, Direct3D 11, 2026-12-21; a flight from space to a city, a full turn tilted at street level, a pan across the city, tiles streaming from the network as it goes, 60,000 heat points shown; then the same turn and a pan tilted at 66° over Paris with 3D buildings at High detail): the flight's 1,139 frames took the globe 1.2 ms typical, 3.6 ms at the 99th percentile and 4.5 ms at worst; the 659 frames tilted with buildings at High took 1.8 ms typical, 3.6 ms at the 99th percentile and 7.7 ms at worst; in both, the time between frames was 16.7 ms typical and 16.8 ms at the 99th percentile and at worst (no frame missed at 60 Hz). The probe also tilts the view by the real mouse and keys at street, city and region height, zooms out to space and back in and checks that the tilt returns, and checks that the tab row marks exactly one tab. `PROBE_CHANNEL=msedge` runs it in Edge, the engine of the desktop app's web view; it passes there too (headless Edge: the globe's work per frame at most 17.2 ms, time between frames 21.9 ms at the 99th percentile, 47 ms at worst). The probe fails when the globe's own work per frame passes 12 ms at the 99th percentile or 40 ms at its worst, or when the time between frames passes 40 ms at the 99th percentile.

## Limits

- The ground stops at 85° north and south (where Web Mercator tiles stop); the poles are plain ice-coloured caps.
- The globe is always lit from over the viewer's shoulder: there is no night side and no sun position yet.
- Heat is not hidden behind hills or buildings, and lines, figures, replays and the heat engine of the other tabs are not on the globe yet.
- Only the Earth for now. The Moon and Mars come next (below).
- The globe draws with WebGL2 in the page, also in the desktop app (its web view); the desktop app's native viewport does not draw it yet.

## What's next

The globe is planned in stages:

| Stage | What | State |
|---|---|---|
| 1 | Earth globe in the web viewer: streamed terrain and map features (buildings by zoom), level of detail from space to street, three looks and satellite pictures, coordinates in every common form, heat from latitude/longitude files and placed data, credits, static tests and a frame probe | done |
| 2 | Bodies beyond the Earth through the same engine: the Moon (NASA Moon Trek LRO WAC mosaic, LOLA heights) and Mars (Mars Trek Viking/MOLA, MOLA heights), each with its radius, tiling (their services use geographic, not Web Mercator, tiles), height source and credit line | open |
| 3 | The other tabs' data on the globe: heat, lines and replays of DCS and other real-world-located recordings drawn earth-centred (the heat engine in earth-centred coordinates), tracks and figures at true positions, and the flat world backdrop and the globe sharing tiles | open |
| 4 | Real-life statistics: choropleth by country/region (counts per area), time slider, and imports of common open datasets (GeoJSON/CSV from public statistics portals) | open |
| 5 | Native viewport: the globe in the desktop app's wgpu viewport (below) | open |
| 6 | Optional photorealistic 3D tiles (Google Photorealistic 3D Tiles, Cesium ion) with the user's own key, entered in the settings and kept only on the machine | open |
| 7 | Game planets: bodies from space games' own data through their extractors | open |

### Native viewport (stage 5, outline)

The desktop app's native viewport (wgpu, `native/`) gets the globe as a second scene beside the level scene:

- **Tiles**: the same worker-built tiles (`buildTile` with `globe` options) are sent to the native side as they arrive, through the existing session packet path for level meshes (positions relative to the tile centre as f32, the centre as three f64); the native side keeps them in a GPU arena with the same LRU budget.
- **Precision**: per-tile model-view computed on the Rust side in f64 from the tile centre and the eye (the same `relativeModelView` maths), heat points as high/low f32 pairs relative to the eye in the vertex shader; reversed-Z with an infinite far plane in place of the web's logarithmic depth (wgpu has float depth and clip control).
- **LOD and requests stay in the web view** (`selectTiles`, `GlobeTiles`), which already runs per frame; the native side only draws the list it is given each frame, so both renderers show the same tiles. The camera packet gains the globe camera (lat, lon, range, heading, tilt) and the frame's eye in f64.
- **Heat**: the same instanced splats into an R16F target and the same composite; the colour scale comes with the packet, so no readback.
- **Labels** stay in the web view's overlay, laid out from the same frame.
- Done when: the probe's flight passes on the native viewport with the same thresholds, and a side-by-side screenshot of both renderers matches.

## For developers

- [`src/globe`](https://github.com/Holdi601/3DHeat/tree/main/src/globe): `geodesy.ts` (ellipsoids, ECEF, horizon test, double splitting), `coords.ts` (typed places, MGRS/UTM back to degrees), `lod.ts` (tile selection by screen-space error, horizon and frustum culling), `camera.ts` (the globe camera, relative model-view matrices, panning, zooming, flights), `tiles.ts` (requests, stand-ins, eviction, ground heights), `gl.ts` (WebGL2 renderer), `heat.ts` (points, kernel, colour scale, file reading), `features.ts` (borders and country names), `store.ts`, `heatActions.ts`.
- [`src/ui/globe`](https://github.com/Holdi601/3DHeat/tree/main/src/ui/globe): the view and the side panel.
- Tiles come from [`src/world/tileBuild.ts`](https://github.com/Holdi601/3DHeat/tree/main/src/world/tileBuild.ts) with `globe: { flat, buildings }`: positions earth-centred relative to the tile's centre instead of on a data plane, the open sea as its own surface at sea level (crisp coasts from space), borders and continent/country/state names added, the height grid returned for the camera's ground clearance.
- Each body brings its ellipsoid (`Ellipsoid` in `geodesy.ts`); the engine takes it as a parameter everywhere. Stage 2 adds the Moon's and Mars's tile builders and tiling schemes.
- Tests: `src/globe/globe.test.ts` (round trips to below a millimetre, every coordinate form including MGRS at all precisions round the world, LOD bounds and coverage, street-level precision against plain floats, zoom-invariant heat, file reading, stand-ins and request order, globe tiles from a synthetic vector tile). Browser probe with pass/fail thresholds: `node tools/probe-globe.mjs [url] [outDir]`.
