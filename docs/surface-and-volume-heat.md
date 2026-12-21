---
title: Paint, cloud and bars
parent: Heat modes
nav_order: 10
---

# Paint, cloud and bars

Spots float in front of the level. **Paint** colours the level itself, **Cloud** fills the air with a coloured fog, and **Bars** stand on the level like a 3D bar chart.

Under the mode bar, **Show the heat as** picks one of four ways to draw any heat mode:

| Choice | What you see | Good for |
|---|---|---|
| **Spots** | Glowing spots floating where things happened (the classic [heat](heat.md)) | everything |
| **Paint** | The ground, the walls and the roofs coloured by the heat around them, like spray paint | ground battles, buildings, maps with hills |
| **Cloud** | A coloured 3D cloud you can fly around and cut open | aircraft, helicopters, anything in the air |
| **Bars** | A bar or a peak on every patch of ground: the more happened there, the taller and brighter | seeing at a glance where the action was, from an angle |

Every heat kind works with all four: plain heat, [difference](difference.md) (with its two-sided colours), [team heat](team-heat.md) (with the team colours), [line heat](line-heat.md) and [directional wedges](directional-heat.md). The [filters](filters.md), the [timeline](timeline.md) window, the [slice](slice.md), value weights and the colour scale with its lock work as they do for spots. The [rate map](difference.md) can be painted (its sums are laid into the grid like the heat), but not drawn as a cloud or as bars (its colours are a share, not an amount): there it stays spots, and the panel says so. The [direction field](directional-heat.md)'s arrows are drawn over paint, cloud and bars as over spots.

## Paint

The heat around each visible surface is laid onto it. Rows close to a surface count for it. A row high in the air is too far from the ground to reach it, so aircraft over a tank battle do not colour the fields under them. **Paint things in the air onto the ground below** turns that off: every row counts for the ground straight under it, at any height.

- **Paint strength** sets how much of the surface's own colour shows through.
- The spread is the sprite radius under **Heat shape**, in true metres: a larger radius paints wider.
- It paints model levels, the tiled terrain of large maps and image maps. With no level loaded the ground is a flat plane at the data's ground height.

Paint lands on whatever surface is seen: the ground, walls, roofs, floors, props and model pieces. Each storey takes the rows on it: rows on the first floor paint the first floor and the walls beside them, not the floor below or the roof above, and rows on a roof paint the roof. Cut the building open with the [slice](slice.md) to see a lower storey's paint.

Every heat setting acts on paint and cloud as on spots: the sprite radius and its shape (falloff, smoothing, the curve editor, centre and edge strength), value weights, the timeline window and lifetimes, filters and hidden teams, team colours and the difference. The colour ramp, saturation, response, minimum heat and the scale lock apply in the same final step for both. Only the pixel clamps and the distance cut are about the screen and do not apply. A window of few rows (up to 600,000) is laid on finer cells, each row exactly, so single spots keep their shape.

## Cloud

The heat becomes a 3D fog. Where it is thick and bright, things were there most often. The colours are the heat colours, and the clear parts of the colour ramp let you see into the cloud.

- **Cloud thickness** makes the fog thicker or thinner. It is measured against the sprite radius: the same data looks as thick whatever grid the map's size and the memory give it.
- **Only some heights** keeps the cloud between two heights: for example only low flying, or only above 3,000 m.
- Turn on the [slice](slice.md) to cut the cloud open along a plane and look at its inside; move the slice to move the cut.

The cloud is read on planes fixed in the world, half a cell apart, across the direction each ray runs most along. A spot of the cloud is read at the same place whatever the camera does, so it does not crawl, shimmer or grain while you pan, turn or zoom, and with the camera still it does not change at all. Where the ground or a height limit cuts a ray, the last slice counts by the share of it that is left, so the cloud's edge on the level does not step as the camera moves.

## Bars

Every patch of ground gets a bar standing on it. Its height and its colour both come from the heat there, on one scale: the tallest bar reaches the top of the scale (full height, the hottest colour), and every other bar stands by its share of it (see **How heights grow**). The legend says so and shows the tallest bar's value on its right end. The bars are exposed from every bar's value (the tallest), not from the picture's 98th percentile as the spots are: that put any hot place smaller than a fiftieth of the bars (a spawn, a chokepoint) as tall as the ordinary ground round it. The spots' **response** curve does not apply to bars. The colour runs up each bar: the foot is the cold end of the scale and only the tip shows the bar's own value, so a tall bar passes through every colour and a short one only through the low ones (in the [difference](difference.md), from neutral at the foot to its side's colour at the tip). The faint end of the scale fades out as it does on the paint.

- **Hexagons** (the default) are six-sided columns on a honeycomb grid, a thin gap (a fiftieth of the width) and a thin line round each face so neighbours read apart. From far away the lines fade out, so a field of small bars does not shimmer; the gap and the bars' size and height stay what they are at every distance.
- **Bars** are square columns on a square grid, like a bar chart standing on the map.
- **Bar width** is how wide each bar is on the ground, in metres, a slider of its own with a number field: the sprite radius does not change the bars. The value steps through 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8 and their tens. With bars shown, the radius keys `[` and `]` step it (Shift five steps; held, it changes smoothly), and the legend says how wide each bar is.
- **The automatic width** comes from how close together the rows lie, not from the map's size: the smallest width of the series at which the data takes at most about 2,500 bars with at least four rows in each. A War Thunder battle 37 km across gets bars tens of metres wide round the action, not 300 m ones. The width you set is kept for each dataset (by its name and size) and comes back when you load it again.
- **The lattice is fixed in the world.** Squares lie `w` apart and hexagons `w` across their flats, both counted from the world's origin, so every bar's edges stay where they are while the camera moves, turns, zooms or the match plays, and two loads of the same match lay the same bars. Nothing about the bars depends on the camera: no width, height or gap changes with distance.
- **Bar height** stretches all of them: at 1 the tallest stands about a tenth as tall as the action is wide (the part a first look frames, not the whole recording: a War Thunder battle's airfields 20 km out made the bars kilometres tall over a town).
- **How heights grow**: **Logarithmic** (the default) counts a bar's rows in powers of ten, from a bar of one row (barely standing) to the tallest: ten times the rows is always the same step up, so a spawn a thousand times busier than the open ground does not flatten everything else. **Linear**: twice the heat, twice as tall (good when the values are close together). Both reach full height at the tallest bar, and the colours follow the heights. Measured on real matches, linear heights put six to nine bars in ten under a tenth of the tallest.
- **Glow for the hottest** sets how much of the top of the colour scale glows (10 % by default), **Glow strength** how strongly: those parts light themselves in their own colour and get a soft halo that lightens the level round them without covering it. In the difference both sides' strongest parts glow.
- A bar is as wide as **Bar width** (wider only where there would be more than 4 million bars, 65,536 on WebGL2, or where the memory would not hold their grid; the panel then says how wide they are drawn, and the next wider value of the series is used). It is a histogram: each row counts once, in the bar whose patch it lies in, and the bar shows its rows' heat per area of its patch (a bar of one row is the legend's lowest step).
- A bar stands where its heat is: on the ground, or on the floor or roof the rows were on.
- The [difference](difference.md): both sides' bars stand up, each in its side's colour from the difference scale. The other side's bars do not hang down: they would vanish into the ground and the floors under them.
- [Team heat](team-heat.md): a bar takes the mix of the colours of the teams that were there, as the paint and the cloud do (the grid holds the mix, not each team apart).
- Lines, directional wedges, the timeline window, playback, filters and value weights build the bars as they build the paint.

Bars have a grid of their own, made for their width: its cells are a third, a half or the whole of a bar across and its corner lies on the bar lattice, so every cell belongs to one bar whole. A new width builds a new grid while the old bars stay shown, and the new bars replace them in one frame. The bars are drawn with four samples a pixel (smooth edges); with the camera still they do not change at all.

## How it works

Spots are drawn on the screen and redrawn whenever the camera moves. Paint and Cloud are built once into a 3D grid fixed in the world ([`worldHeat.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/render/worldHeat.ts)):

1. **Rows into the grid.** A compute pass made from the sprite shader's own code (so filters, groups, the difference's sides, lifetimes and the slice are the same) adds each row to its cell. Round spots add to one cell and are then spread by the sprite's kernel in two folds (across, then up). Wedges and line heat stamp their own shape into the cells they cover.
2. **Layers by the data.** For Paint the layers follow where the rows are: thin where most rows are (the ground, each floor), thick where few are (the air). A row far above the ground then never reaches it, however high the aircraft fly. The Cloud's layers are even.
3. **Size by memory.** Cells are a third of a sprite radius across where the GPU memory allows, and larger where it does not: the grid takes an eighth of the GPU budget, between 64 MB and 768 MB. Where the memory is short, Paint gives up layers (48 at most, 12 at least) before its cells grow, so a small radius on a big map stays near its size. Where a spot still cannot be drawn as small as the radius asks, the panel under **Show the heat as** says how wide it is drawn at least.
4. **Built a slice at a time.** A frame adds up to 16 million rows (2 million for wedges and lines), and the new field replaces the old one only when it is complete, so a half-built field is never shown. A growing timeline window only adds its new rows; a moving window starts the next build when the current one is done.
5. **Drawn.** Paint reads the grid at every visible surface into the heat buffer, where the colour scale, the auto-exposure and the legend treat it as any heat. Cloud marches a ray through the grid per heat pixel, reading it where the ray crosses planes fixed in the world, adds up how thick the heat is front to back and colours the ray by the hottest heat on it, so a hot place shows its colour from every side instead of hiding in the faint heat round it; that hottest value is also what the auto-exposure meters. Bars ([`worldBars.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/render/worldBars.ts)): once a new field is shown, a pass on the GPU folds every column of the bars' grid into a bar (the sum of its cells, and the height it stands at) and lists the bars with heat; every frame then draws the listed bars in one instanced draw whose count never leaves the GPU, each bar built in the vertex shader, depth-tested against the level. Every bar's value is what the auto-exposure meters, so the exposure does not depend on how tall the bars stand. WebGL2, with no compute and no indirect draw, folds with a fragment pass and runs every bar's vertices, dropping the empty ones.

Until the first field is ready the spots stay on screen, and the paint or cloud then fades in over them in less than half a second. A grid of new settings (another radius, another level) is built while the old field stays shown. A new build (another heat mode, a moved window) waits until the last field has been folded, so two builds are never mixed in one picture. The field shown keeps the colours it was built for until the new one replaces it: a click on Difference or Teams shows the old picture in its own colours, then the new one, never the old field in the new mode's colours.

The explanations under **Show the heat as** can be hidden with **Hide tips** next to it (and shown again with **Show tips**); warnings stay.

Because the grid does not depend on the camera, moving the camera never rebuilds it: under motion only the paint, the march or the bars' draw runs. The colour scale does not change while zooming.

WebGPU and WebGL2 both draw them. WebGL2 has no compute passes, so there every row stamps its own shape into the grid ([`webgl2/worldHeat.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/render/webgl2/worldHeat.ts)): the sprite shader is turned into one that draws, for each row, a square over the cells its spot (or wedge, or line segment) covers in each layer it reaches, into a flat texture that holds the grid's layers side by side. The same sums as on WebGPU come out, so the two look the same; the build takes fewer rows a frame. Only a graphics mode that cannot add up floating-point numbers shows the choices greyed out.

## Checking it

`node tools/probe-world-heat.mjs` (with a dev server on its port):

- `--parity` lays flat synthetic rows on the ground and compares the painted field with the sprites' field from straight above, where both show the same thing.
- `--shots` takes a picture of every heat kind as spots, paint, cloud and bars (`--bar-style columns` for columns).
- `--perf` measures frame times while the camera orbits and zooms, and how long a build takes; `--list` takes a file of data files, `--game`/`--map` loads their level.

`node tools/check-bars-cloud.mjs --target webgpu|webgl2 --serve` (or `--target app --exe <3dheat-app.exe> --hidden`) is the bars' and the cloud's gate, on a synthetic match of a million rows. It reads back every frame and fails when: a still frame changes; a line between two bars lies off the world lattice (from straight above, while the view pans by fractions of a pixel and turns, and while the match plays); the bars cover a different share of one world rectangle at another zoom; a width set by number or by the `]` key is drawn other than asked, or its build drops a frame; the cloud changes at rest, does not move exactly with a pan, or changes brightness with the zoom; or the bars or the cloud cost frames against plain sprites while the camera orbits. CI runs it on software WebGL2 (`native.yml`).

Measured on an RTX 5080 at 1280×800 (WebGPU), every heat kind:

| Check | Result |
|---|---|
| Parity with the spots (1 M flat rows, top view) | p50/p90 of the lit texels within 0.2-2.7 %, total within 0.3 %, SSIM 0.94-0.998 (spots, wedges, lines, teams per colour channel, difference) |
| Paint, 6.8 M rows of 17 tank matches on a 4 km level, radius 30 m | frames p99 17.5-19.4 ms, max 25 ms while orbiting and zooming; the paint itself under 0.1 ms of GPU time; a full rebuild 75-300 ms spread over frames, worst frame 24 ms |
| Cloud, 2.3 M rows of six air sessions over a 900 km theatre | frames p99 17.2-18.5 ms, one orbit run 22 ms with a single 35 ms frame (the march took 0.5 ms of it); the march 0.1-0.5 ms of GPU time; a rebuild 60-95 ms, worst frame 18 ms |
| Zoom and flicker checks (`tools/check-visual.mjs`, software WebGPU) | the paint's heat holds within 1-2 % from 55 m to 20 km; under pan, orbit, dolly and playback it moves 0.1-0.8 %, the cloud's colour 0.1-0.3/255 |

On WebGL2 (`--backend webgl2`, same machine and data):

| Check | Result |
|---|---|
| Parity with the spots (1 M flat rows, top view) | p50/p90 within 0.4-2.4 %, total within 0.2 %, SSIM 0.977-0.999 (spots, wedges, lines, teams per colour channel, difference, rate map, disc, painted down) |
| Paint, 6.8 M rows of 17 tank matches, radius 30 m | frames p99 17.3-19.0 ms while orbiting and zooming; in a first run three of the ten motions had p99 25-35 ms, as the spots had in that run; the paint under 0.1 ms of GPU time; a full rebuild 430 ms (lines 1.5 s) spread over frames, worst frame 20-33 ms |
| Cloud, 2.3 M rows of six air sessions | frames p99 17.2-18.7 ms; the march 0.1-0.4 ms of GPU time; a rebuild 160 ms (lines 510 ms), worst frame 17-19 ms |
| Zoom and flicker checks (`tools/check-visual.mjs`, software WebGL2) | the paint's heat holds within 1.9-2.4 % from 55 m to 20 km (lines 6.6 %); under pan, orbit, dolly and playback it moves 0.2-2.1 %, the cloud's colour 1.1-2.6/255 |
