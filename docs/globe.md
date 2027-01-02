---
title: World map (Globe)
nav_order: 24
---

# World map

The **World map** tab (called Globe before December 2026) shows the whole earth as a 3D map. The ground is streamed from open map data as you look around: from space only continents, seas and borders, more detail as you come down - roads, rivers, lakes and towns, and the buildings standing in the streets. Put your own rows on it - spots of heat or 3D columns - from any file of coordinates (latitude and longitude, MGRS, UTM), from a map grid (GeoTIFF), or from loaded data that knows where on the earth it is; show countries and states, pick some, and read the total of what lies in them.

## Use it

1. Press **World map** in the bar at the top of the side panel (or `Ctrl+Shift+6`).
2. Move around - the same keys and mouse as the other tabs' map views ([keyboard reference](keyboard-reference.md#world-map-tab)):
   - **Drag** (or middle-drag) moves the earth under the pointer; `W` `A` `S` `D` or the arrows move it while held.
   - **Scroll** zooms to where the pointer is; `Space` or `E` goes up, `Q` down, `=` and `-` zoom; **double-click** flies closer there.
   - **Right-drag** (or `Shift`+drag) turns and tilts the view; held, `Shift+W`/`Shift+S` tilt and `Shift+A`/`Shift+D` turn.
   - `O` looks straight down with north up (2D), `I` tilts into the 3D view, `R` turns north up at the look's tilt, `F` flies to your data, `Shift+F` shows the whole earth.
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
6. **Mark a place** above the map, then click the map: a pin with a few words stands there. The panel lists the marked places: fly there, change the words, take a mark off. In a [session](multiplayer.md) everyone sees them; those who may draw add their own.

## How the ground looks

| Look | What is drawn |
|---|---|
| **Map** | A flat map: land cover, water, roads, railways, airfields, borders. No heights, no buildings. Nothing about heights is downloaded. |
| **3D buildings** | The flat map with the buildings standing on it, at their mapped height. |
| **Terrain** | Hills and mountains at their real height, with the buildings. |

The bar at the top of the view switches the **colours of the earth**: **Natural** (the map's or the satellite pictures' own), **Dark** (the same, darker and calmer, so columns and lines stand out) and **Quiet** (only a dark sea and one plain land colour: no roads, fields or cities). In the side panel **Names of places** switches the names, and **Thin blue rim of air round the earth** the glow at the edge of the ball - switch it off when you compare colours there.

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

## Data on the map

Open the **Data on the map** section:

- **Open a file…** (or drop it on the globe) reads
  - a table (comma, semicolon or tab separated) whose first row names the columns: `lat`/`latitude` and `lon`/`lng`/`longitude`, or one column `mgrs`, `utm`, `position` or `coordinates` holding places in any of the forms above. An `alt`/`height` column (metres) is the height; every other number column can be shown. A `weight` or `value` column is shown first;
  - GeoJSON: points as rows, polygons as shapes (below); or a JSON list of records with the same field names;
  - a map grid: GeoTIFF (`.tif`; also BigTIFF, tiled or in strips, uncompressed or packed with LZW, Deflate or PackBits; in latitude and longitude, web Mercator, UTM or Mollweide) or an ASCII grid (`.asc`).
- **Use the loaded data** puts every row of the loaded data on the globe with its number columns, when the data says where on the earth it is: a Tacview recording, or a table from the [Watcher](https://github.com/Holdi601/3DHeat-Watcher) (DCS, MSFS, X-Plane, IL-2) - see [World backdrop](world-backdrop.md#where-the-data-is-the-geographic-reference). DCS data is placed through its theatre's own projection.
- **People of the world, 2025** loads an example that comes with 3DHeat: how many people live where.

The panel says how many rows were read; rows whose place cannot be read are counted and left out, never guessed. Files are read in the background, piece by piece, so the globe keeps moving meanwhile.

Above the view, one click changes how the rows are shown: **Spots**, **Columns** or **Hidden**.

### Your recording on the earth

A recording that knows its place on the earth (a Tacview recording, or a DCS, Microsoft Flight Simulator, X-Plane or IL-2 table from the [Watcher](https://github.com/Holdi601/3DHeat-Watcher)) can be watched on the globe itself:

1. Drop it on the globe, or load it on **Heatmap** as usual and open **World map**.
2. Press **Recording** above the view. The map flies to where it happened; every aircraft, ship, vehicle and person stands there as the same figure as on the Match tab, at its real size, with its way behind it. From far away each one is a dot in its side's colour.
3. The time bar at the bottom plays it (`K` plays and stops). Choose how fast, and how much of its way stays behind each unit: nothing, the last seconds or minutes, or the whole way.
4. Point at a unit to read its name, type, height and speed. Click it to pick it; **Follow** then takes the view along. Turn and zoom as you like while following; drag the map to stop.
5. While following, choose the camera beside **Follow**. They are the Match tab's ([Match replay](match-replay.md)): **Behind**, **Orbit**, **Their eyes**, **Fixed**, **Eyes on the target**, **Past them at the target** and **From above**. The two with a target look at a second unit: click it on the map.

In a session, a recording or a file that you do not share keeps its place to itself: the others do not see where you look or point on the World map until you press **Show the others** in the line on the map (see [Multiplayer](multiplayer.md)).

Shots fly and explosions flash as in the Match tab: tracers, shells, bombs, and missiles with their smoke; a unit that burns has flames and smoke on it for as long as the recording says so. **Shots, explosions and fires** in the side panel switches them off. **Hits on units** leaves a mark on the figure where each hit landed, and **Near misses** shows shots that went close by, both as on the Match tab. People move by their own game's movements where a figure pack for that game is installed.

`F` flies back to the recording. The moment you are at is the same as on Heatmap and Match, and stays when you change tabs. A recording with several matches has a choice of match in the side panel under **Your recording on the earth**, where the names can be switched off too.

Places are exact: the recording's own flat map is bent onto the round earth piece by piece, to within a centimetre. The ground is the globe's, though, and it can lie some metres higher or lower than the ground in the game. So vehicles, people and parked aircraft stand on the globe's ground. An aircraft that takes off or lands goes over from the globe's ground to its recorded height bit by bit, so it neither jumps nor sinks into the runway.

### Columns

Each column stands on one cell of the earth and shows that cell's rows. All cells of one size cover the **same area** wherever they lie (a HEALPix grid on the WGS 84 ellipsoid), so a column at the equator and one in Norway can be compared - squares of latitude and longitude would shrink towards the poles.

- **Height shows** and **Colour shows**: the number of rows, or the sum, the average or the highest value of any number column. The two can differ: height for how many, colour for how high.
- **Cell size**: **Fit the zoom** makes cells finer as you come closer. Every cell has exactly four finer ones in it, and a column splits into its four, which start where it stood and as high as it was - nothing pops. Between two sizes the view waits until the finer one is clearly due, so it never flips to and fro. The slider picks one size instead, from about 1,600 km across down to about 25 m.
- **How tall**, **Shape** (round, square, hexagon), **Thickness**, **Solid** (how see-through) and four colour scales. Every scale goes steadily from dark to light, so more reads as more also in greyscale and with a colour vision deficiency.
- **Heights**: **In proportion** (twice the value, twice the height) or **Small ones raised** (the square root; the legend then says so).

The **legend** at the bottom left says what the colours and the full height stand for and how large a cell is. The scale is set by all rows, whatever is picked, so counting only one country never makes its columns grow. The very highest cells (one in two hundred) lie above the end of the colour scale: they take its last colour and go on growing in height, so no two different values look the same height.

**Point at a column** to read its exact value, the nearest town, the country, how many rows it stands for and how large its cell is.

Columns are solid things in the scene: the earth hides those behind it, hills and mountains hide those behind them, and each stands on the ground at its place.

### Spots

Spots are the heat map: each place spreads a spot of colour, and rows closer than about a metre become one point with their weights added.

- **Spot size** is how far each place spreads its heat on the ground (metres). It starts at a size that suits the data's spread (about a two-hundredth of it); **Spot size to fit the data** goes back to that.
- **Strength** makes the whole heat hotter or cooler; **See-through** sets how much of the ground shows through.

The colours mean the same at every zoom: the hottest place on the earth is the top of the scale, worked out once for the spot size, so zooming in or out changes how large a hot spot looks, never how hot it reads. Far out, where a spot would be smaller than a pixel and a half, it is drawn that large and correspondingly fainter, so nothing vanishes between pixels and the total heat stays the same.

Spots keep their height: data from aircraft floats at the aircraft's altitude. They are drawn over the ground, not hidden by hills or buildings in front of them. Above six million rows only columns are offered.

## Charts beside the map

Press **Charts** above the view. A row of charts opens under the map, and both belong together:

- **From a chart to the map.** Point at a bar: after a moment the map shows only what the bar stands for - spots, columns, paths and the units of a recording alike. Go away and all is back. A **click keeps it**, another bar is added, a click on the same bar lets it go. In a chart with an axis (time, height, speed...) **drag across it** to keep a range.
- **From the map to the charts.** Click a country (with **Countries** on), draw an area or a band, click a column, or click a unit of the recording: the charts then show only that.
- What is picked stands as small tags in the bar's head; a click on one lets it go, **Show everything** lets go of all. The large number on the map always counts the same rows as the charts.

Every chart shows what all the *other* picks leave, never its own. So with one airline picked, the airline chart still shows the others to choose from, while all other charts are of that airline.

Which charts there are depends on the data:

| Data | Charts |
|---|---|
| Any rows | by country (or state, or your own areas), from south to north, each column of numbers, by height |
| Rows with words (a kind, a type, a side, a name) | one for each such column |
| Rows with a date or time | over time, with a line where the recording's or the paths' clock is |
| Flights | airline, aircraft type, hour of the day, flying height |
| A table by country | the highest values, and the values over the years (of the countries you picked, else of the highest five) |

The bars show the same measure as the columns: choose **Height shows** in the side panel, and *sum of people* or *number of rows* is what both say. **+ Chart** adds one that is not there; the **...** of a chart shows it as a table or takes it out. When a few values lie far above all others, the last bar holds them all and says so ("≥ 95") instead of squeezing the rest flat.

With only a recording on the map, opening Charts counts its samples: pick a side, a type or a unit, and only those fly on the globe; drag over the time, and only that part of their ways is drawn.

A traffic picture (a raster shown as **Density**) always shows everything; the bar says so and points to **Columns**. Days of flights from their small summaries have charts by country and from south to north only.

## Traffic: paths and density

**Paths** draws what moved - aircraft, ships, vehicles, players - as fine lines, and the more paths run through a place, the brighter it is, so the routes appear by themselves.

- **What makes paths.** Loaded data whose rows say who they are and when (Tacview, Watcher tables, a table of your own with a name or id column and a time column), and aircraft traces: a day of the [adsb.lol](https://www.adsb.lol/docs/open-data/historical/) history as published (`.tar`, or its parts `.tar.aa`, `.tar.ab` ... all chosen together, nothing to unpack), or single trace files, also from your own readsb or tar1090 receiver. Several days can be opened together.
- **Honest lines.** Between two positions the line follows the great circle. Where nothing was received for longer than **Join gaps of up to** (30 minutes unless you change it) the line stays open. A jump no aircraft could fly is not joined. Positions that change a path by less than a stated distance are left out when a file is read, and the panel says how many positions there were, how many remain and that distance.
- **What the colour means.** Kilometres of path per square kilometre, added up over all paths. A path is a stated width on the ground; seen from so far away that this is less than a pixel, it is drawn a pixel wide and that much fainter. So a colour means the same from space and over a harbour. **By multiples** (logarithmic) or **By rank** (percentiles) lets a faint route and the busiest strait show in one picture; the legend says which. By multiples leaves some room above all but the busiest thousandth of the cells and grows steeply towards it, so main routes stand out from the many quiet ones; it spans ten thousandfold at most, and everything quieter has the darkest colour; where the values hardly differ it does neither, and an even area keeps an even colour.
- **Which paths**: by height, time of day, aircraft type, airline (from the callsign) and the beginning of a callsign, registration or name. The bars show how much path there is at each height and hour; drag over them. The picture follows at once, the total within a moment. The colour scale stays that of all paths, so two filters can be compared.
- **At their height** lifts the paths of aircraft off the ground, **10 times as high** stretches the heights so climbs show from far away.
- **Columns** shows the same paths as kilometres and hours under way per cell, with the exact total, also by country and area.

**Many days at once.** **Save a summary of this day** writes a small file (`.h3dday`, a few MB for all the world's flights): the kilometres and hours in every cell of about 6 km, in five bands of height and each country's part apart, with the counts by hour, type and airline. Open many of them together and they are added up: density, columns, totals, countries and stories work as with a single day, and the bars choose the heights. A day given twice counts once, and the panel names it. For one callsign, one hour in one place or the replay, open the day itself.

**Play** at the bottom runs the paths in time: every aircraft or vehicle under way as a small arrowhead between its two nearest positions, with as much path behind it as you choose. Point at one for its callsign, type and airline.

**Density of a grid.** A map grid (GeoTIFF or ASCII in latitude and longitude or web Mercator), for example a ship traffic grid, can be shown cell by cell with **Density**. The file is not converted and not unpacked: a smaller copy is made while it is read, and finer cells are read from the file where you look closer. The file may be far larger than the memory; one of 9.8 GB (2.4 billion cells) takes about a minute and a half. Cells counted per cell are shown per square kilometre, because cells get narrower towards the poles; **Measured** shows the numbers as they are. For a file that does not say what it counts, the legend only says *quiet* to *busiest*, and there is no total until something is picked: then it is a share of everything. Closer than the file's cells the picture is rounded between them instead of showing blocks; nothing is added by that, the cells stay as coarse as they are. Files of more than half a billion cells are added up in small blocks for columns and totals: the total of all is exact, and along a border a block counts for the country its middle is in (the panel says so).

The **Quiet** look (dark sea, plain land, thin borders) suits both.

## Countries

**Countries** in the bar over the view shows the borders; the **Countries** section has the rest.

- Click a country to **pick** it, click it again to let it go; pick as many as you like, each gets its own colour. Or type a name (in your language or in English, or a code like `FI`) and press `Enter`: it is picked and the view flies there.
- **States and provinces** shows the parts of all countries instead. GeoJSON polygons you open become a third set, **From the file**.
- With data loaded, picking countries **counts only what lies in them**: the columns elsewhere sink away, and the large number at the left is the exact total, with its share of everything. **Count only inside the picked ones** switches that off.
- **Fill** and **Line width** set how strong the colour and the lines are.

**Places**, the World map's list page, lists the places in the data: every country (or state, with **States and provinces**) that holds rows the filters keep, most rows first, with the count. A click flies there. Rows at sea or off the shapes are counted below the list.

The number is added up from the rows themselves, not from the columns on screen, so it does not depend on the cell size. A row belongs to the country its place lies in; one up to two kilometres off a coast counts to that coast (harbours, small islands and rounded coordinates). The rows of the people of the world were counted by country from the original grid.

The shapes lie on the ground itself, over hills and valleys, flat or steep, sharp at every zoom: they are drawn as thin volumes that cut the ground, not as a second surface over it, so they never flicker against it and never sink into a mountain.

**Which borders.** The shapes are [Natural Earth](https://www.naturalearthdata.com/)'s, at 1:10 million (1:50 million from far away). Natural Earth draws who controls the land in fact. Some borders are disputed; showing them this way takes no side. Coasts are simplified: near the ground they may differ from the map under them by some hundred metres.

### Countries coloured by a value

Open a table with one row per country - a name in English or your language, or an ISO code, and any number columns, also with a year column - and the countries are coloured by it. The same works for states and provinces, for GeoJSON shapes that carry numbers, and for the rows on the map counted per country.

- **Divide by** nothing, the area in km², or another column of the table (people, for a value per person).
- Colours **by rank** or **evenly** with the value; the legend says which and how many areas have a value. **By rank** gives every colour the same share of the land that has a value, so the steps are spread over the whole map and not used up by many tiny countries; equal values have one colour. Areas without a value stay uncoloured.
- **Raised** makes each country a block as high as its value: twice the value, twice the height. Every block stands on a plate of 9 km, so no mountain comes through a low one. Names stand on top of their country, and one behind a taller country is left out. Small islands stand lower than their value, at most twice as high as they are wide; their colour is right.
- The list below shows the order; point at a country for its exact value. Names in the table that are no country known here are listed, not dropped silently.

## Count in an area

- **Between two latitudes** draws two lines round the earth; drag them on the globe and the total counts along. **The latitudes of the picked countries** sets them to a country's south and north.
- **Between two longitudes**, or **Draw an area**: click its corners; a double click closes it.
- Areas and picked countries go together: what lies in all of them is counted. Every total is added up from all rows.

## True size

Flat maps stretch the north. With a country picked, **True size** lays a copy of its shape elsewhere on the earth: slid along its own latitude, anywhere, or held in the middle of the view while the earth turns under it. The shape is turned round the earth's middle, never stretched; its north stays north.

## Stories

**Story** turns what you found into a short film:

1. Set the map as you want it - place, tilt, columns, countries, area - and press **Save this view as a step**. Give it a title and a sentence; `{total}` and `{share}` in it become what is counted there. **Name this place** puts a label at the middle of the view.
2. Move on, save the next step, and so on. Between two steps the camera flies, and the lines, copies and heights move along, so the total counts on the way.
3. **Play** shows it (space pauses, the arrows go step by step, `Esc` leaves). **Save as a video** writes MP4 or WebM up to 3840 x 2160: each picture is taken only when everything on it is loaded. The sources of all that is shown are written into every picture.

A story can be saved to a file and opened again; the data itself is not in it. **New** or an opened file takes the place of the story there is; **Undo** beside them brings it back until 3DHeat is closed. **Example: the same latitude** makes one from the people of the world.

## Sources and their terms

The globe uses the same open sources, the same tile cache and the same limits as the [world backdrop](world-backdrop.md). Their licences and how 3DHeat stays inside them are listed under [World backdrop: sources and terms](world-backdrop-sources.md).

| What | Source |
|---|---|
| Roads, railways, water, land cover, borders, buildings, names | [OpenFreeMap](https://openfreemap.org) vector tiles (OpenMapTiles schema) from [OpenStreetMap](https://www.openstreetmap.org/copyright) |
| Heights | [Mapterhorn](https://mapterhorn.com) (Copernicus GLO-30 and national surveys); the AWS Terrain Tiles if it cannot be reached |
| Satellite pictures (optional) | [EOX Sentinel-2 cloudless](https://cloudless.eox.at) 2016; USGS National Map orthoimagery over the US, IGN BD ORTHO over France |
| Countries, states and provinces, town names in the read-out | [Natural Earth](https://www.naturalearthdata.com/) (public domain) |
| The people of the world (the example) | [GHSL GHS-POP R2023A](https://human-settlement.emergency.copernicus.eu/ghs_pop2023.php), European Commission, Joint Research Centre (CC BY 4.0), added into cells of about 13 km |
| Flight history (files you open) | [adsb.lol](https://www.adsb.lol) and its contributors, [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |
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

The layers on top were measured the same way (1600 x 900, 60 Hz, 2026-12-21) with `node tools/probe-globe-columns.mjs` and `node tools/probe-globe-traffic.mjs`; the time between frames was 16.8 ms at the 99th percentile and at worst in every one of these motions:

| Motion | Globe's work per frame: typical / 99th percentile / worst |
| --- | --- |
| Space to a city and back over the people of the world, columns splitting and joining | 2.5 / 8.8 / 12.7 ms |
| 1.2 million columns in view, turning and coming closer | 0.7 / 1.3 / 3.1 ms |
| 310,000 pieces of path, from space to near the ground and back | 0.8 / 2.1 / 3.2 ms |
| Replay of the same paths | 0.8 / 1.2 / 1.4 ms |
| The example story playing | 0.8 / 2.3 / 4.7 ms |

A real day of flights (97 million received positions, 3.6 GB) opens in about 42 seconds from a local disk; its replay over Europe took 0.6 / 1.0 / 1.2 ms a frame. The probes also check that totals are right, that an even grid keeps one colour at every distance, and that a view at rest draws nothing.

## Limits

- The ground stops at 85° north and south (where Web Mercator tiles stop); the poles are plain ice-coloured caps.
- The globe is always lit from over the viewer's shoulder: there is no night side and no sun position yet.
- Spots, paths and traffic grids are not hidden behind hills or buildings (the earth itself hides them). The figures and trails of a recording are.
- In a [session](multiplayer.md) a file that one member opened on the globe stays yours: the others read that you look at data they do not have, not what it is called, what its columns are or what you pick in it. Whoever opens the same file sees the same rows. The recording that is loaded for everyone does show for everyone.
- Only the Earth for now. The Moon and Mars come next (below).
- The globe draws with WebGL2 in the page, also in the desktop app (its web view); the desktop app's native viewport does not draw it yet.

## What's next

The globe is planned in stages:

| Stage | What | State |
|---|---|---|
| 1 | Earth globe in the web viewer: streamed terrain and map features (buildings by zoom), level of detail from space to street, three looks and satellite pictures, coordinates in every common form, heat from latitude/longitude files and placed data, credits, static tests and a frame probe | done |
| 2 | Bodies beyond the Earth through the same engine: the Moon (NASA Moon Trek LRO WAC mosaic, LOLA heights) and Mars (Mars Trek Viking/MOLA, MOLA heights), each with its radius, tiling (their services use geographic, not Web Mercator, tiles), height source and credit line | open |
| 3 | The other tabs' data on the globe: heat, and recordings played with figures, trails, names and a follow camera | done |
| 3b | Hit marks, near misses and the Match tab's cameras on the globe; the globe, its recording and its charts in a session | done |
| 3c | The flat world backdrop and the globe sharing tiles | open |
| 4 | Real-life statistics: 3D columns on an equal-area grid, countries and provinces, totals by country, GeoTIFF and ASCII grids | done |
| 4b | Traffic density from paths and grids, a day of flights replayed; countries coloured by value; totals by latitude, longitude or a drawn area; true sizes; stories with saved places and video | done |
| 4c | Many days of flights at once from a small summary of each day | done |
| 5 | Native viewport: the earth, its tiles and the heat drawn by the desktop app's wgpu viewport (below) | built and tested, not switched on |
| 5b | The layers on the earth (columns, countries, paths, recordings) in the native viewport, and the app's World map tab using it | measured, not built: the page is as fast (below) |
| 6 | Optional photorealistic 3D tiles (Google Photorealistic 3D Tiles, Cesium ion) with the user's own key, entered in the settings and kept only on the machine | open |
| 7 | Game planets: bodies from space games' own data through their extractors | open |

### Native viewport (stage 5)

The desktop app's own viewport (wgpu, `native/`) can draw the globe in place of the level's scene. The app does not use it yet: the World map tab stays with WebGL2, which was measured to be as fast.

- **The page keeps the choice of tiles** (`selectTiles`, `GlobeTiles`), the camera and the tiles' lives. The viewport draws the list each frame names, so both always show the same ground.
- **Tiles** go over once each (`viewport_globe`), as they were built. A thread of the viewport's own squeezes them to less than half their size and makes the buffers, so the drawing thread never waits for one. A tile let go before it arrived is dropped when it does.
- **Precision**: the eye, the view's axes and each tile's centre are sent in double. The tile's place is worked out from them in double and rounded only at the end. Heat points have a high and a low float each.
- **Depth** is a 32-bit float, reversed, with no far plane. The page's logarithmic depth has to be written for every pixel; this one lets the card leave hidden pixels out early.
- **Heat**: the same bumps added up in a 16-bit float picture and coloured by the same scale. Points go over in slices, one a frame, and are shown once all are there; other weights (some rows left out by a chart) go over alone.
- **Labels** stay in the page, laid out from the same frame.
- **How it is checked**: the page writes made-up scenes as bytes, with the places of their marks on the screen worked out in double (`native/vectors/globe`). The Rust side reads the same bytes, must place the marks to a hundredth of a pixel, and must not tremble by more than a twentieth of a pixel on a 4K screen three metres over the ground. Every message and frame goes through wgpu's checks on a device that draws nothing. In CI the picture is drawn by a software card, and the marks' colours are looked for where they belong.
- **Why the tab does not use it**: the same tiles and heat were drawn by both on one card (RTX 5080, 2026-12-31, the card's time a frame):

  | Scene | Page, 2224x1396 | Native, 2560x1440 |
  |---|---|---|
  | A city, 3 million triangles | 0.78 ms | 0.58 ms |
  | The Alps | 0.39 ms | 0.34 ms |
  | Heat of 537,000 points | 0.23 ms | 0.20 ms |

  A frame has 16.7 ms at 60 a second, so the switch would win at most 0.2 ms of it. What a frame with a big recording does cost is working out where every unit is, and that stays in the page either way.

## For developers

- [`src/globe`](https://github.com/Holdi601/3DHeat/tree/main/src/globe): `geodesy.ts` (ellipsoids, ECEF, horizon test, double splitting), `coords.ts` (typed places, MGRS/UTM back to degrees), `lod.ts` (tile selection by screen-space error, horizon and frustum culling), `camera.ts` (the globe camera, relative model-view matrices, panning, zooming, flights), `tiles.ts` (requests, stand-ins, eviction, ground heights), `gl.ts` (WebGL2 renderer), `heat.ts` (points, kernel, colour scale), `features.ts` (borders and country names), `store.ts`, `heatActions.ts`.
- Data, columns and countries: `cells.ts` (the equal-area grid), `places.ts`, `raster.ts` and `rasterPlaces.ts` (reading files), `regions.ts` (which country a place is in), `data.ts` (rows sorted along the grid once; levels, totals and shares from that), all in one worker (`dataHost.ts`, `dataWorker.ts`, `dataClient.ts`); `columnsMesh.ts`, `columnsGl.ts`, `columnsView.ts` (columns), `shapeMesh.ts`, `shapesGl.ts` (countries laid on the ground through the stencil buffer), `skyGl.ts`; `traces.ts`, `tar.ts`, `tracesRead.ts` (aircraft traces, read in several workers), `tracks.ts` (paths: filter, thinning per distance, cells, replay pieces), `tracksGl.ts`, `moveGl.ts`, `grid.ts`, `days.ts` (a day as a small summary), `gridGl.ts` and `densityGl.ts` (traffic added up in a float picture and coloured through one scale); `choropleth.ts`, `compare.ts`, `story.ts`, `storyPicture.ts`, `storyVideo.ts`; `layers.ts` (all of it, frame by frame), `layerStore.ts`, `layerActions.ts`.
- Charts: `charts.ts` (counting in the worker; every row has a bit for each part of the filter it fails, `data.ts`, so a chart leaves its own part out and pointing at a bar works out one part only), `chartList.ts` (which charts there are, what a click means, numbers to a chart), `countsHand.ts` (new numbers go to the cards one a frame), [`GlobeCharts.tsx`](https://github.com/Holdi601/3DHeat/tree/main/src/ui/globe) (the bar). The drawing is the viewer's own `src/charts`.
- Native viewport: `src/globe/native/` (`globePacket.ts` the bytes, `globeWgsl.ts` the shaders, `nativeGlobe.ts` what is sent when), [`globe.rs`](https://github.com/Holdi601/3DHeat/tree/main/native/crates/viewport/src/globe.rs) (the drawing); tests `globePacket.test.ts` and `native/crates/viewport/tests/globe.rs`. After a change of a shader run `UPDATE_WGSL=1 npx vitest run src/render/native/shaderExport.test.ts`, after one of the bytes `UPDATE_GLOBE=1 npx vitest run src/globe/native/globePacket.test.ts`.
- Recordings: `earthPlace.ts` (a recording's flat map to the round earth in cells of 4 km, and which way is up there), `trails.ts` (each unit's way in pieces, thinned, laid on the ground where it drove), `earthUnits.ts` (figures from the Match tab's `FigureReplay` put on the earth, picking, labels), `earthShots.ts` (tracers, smoke and explosions from the Match tab's `WeaponLayer`, bent onto the earth), `unitsGl.ts` (trails, far dots and shots), `unitsLayer.ts` (clock and frame), `unitsStore.ts`, `recordingDrop.ts`, `gameGround.ts` (how high the game's own ground was under each unit, so that what is parked stands on the globe's), `followView.ts` (the cameras).
- In a session: `viewShare.ts` (what the view tells and takes), [`src/session`](https://github.com/Holdi601/3DHeat/tree/main/src/session): `viewSlicesGlobe.ts` (the parts of the view that are kept the same), `globeLive.ts` (camera, pointer and followed unit while they move) and `timedTrack.ts` (someone else's camera shown a moment late and evenly, however unevenly it arrives). Tests: `globeTogether.test.ts` (whole viewers on a bad line), in the browser `node tools/smoke-globe-session.mjs [dist] [outDir]`.
- The shipped shapes and the example are made by `tools/build-globe-shapes.mjs` and `tools/build-globe-population.mjs` from the originals.
- [`src/ui/globe`](https://github.com/Holdi601/3DHeat/tree/main/src/ui/globe): the view and the side panel.
- Tiles come from [`src/world/tileBuild.ts`](https://github.com/Holdi601/3DHeat/tree/main/src/world/tileBuild.ts) with `globe: { flat, buildings }`: positions earth-centred relative to the tile's centre instead of on a data plane, the open sea as its own surface at sea level (crisp coasts from space), borders and continent/country/state names added, the height grid returned for the camera's ground clearance.
- Each body brings its ellipsoid (`Ellipsoid` in `geodesy.ts`); the engine takes it as a parameter everywhere. Stage 2 adds the Moon's and Mars's tile builders and tiling schemes.
- Tests: `src/globe/globe.test.ts` (round trips to below a millimetre, every coordinate form including MGRS at all precisions round the world, LOD bounds and coverage, street-level precision against plain floats, zoom-invariant heat, file reading, stand-ins and request order, globe tiles from a synthetic vector tile). The charts have `charts.test.ts` (every chart against a plain count over the rows, picks and ranges, spots and paths). The data side has its own: `cells`, `regions`, `data`, `shapeMesh`, `raster`, `columnsView`, `tracks`, `grid`, `choropleth`, `compare` and `story` `.test.ts`. Browser probes with pass/fail thresholds: `node tools/probe-globe.mjs [url] [outDir]` and `node tools/probe-globe-columns.mjs [url] [outDir]`. Recordings: `src/globe/units.test.ts`, and in the browser `node tools/probe-globe-units.mjs [dist] [outDir]` (also `PROBE_LAYOUT=docks PROBE_ONLY=reach`: every control at hand in that layout; a made-up flight of 120 units: figures where they belong, playing, following, picking, frame times). Charts: `node tools/probe-globe-charts.mjs [dist] [outDir]` (30,000 made-up ships: pointing, clicking, dragging, picking on the map, frame times).
