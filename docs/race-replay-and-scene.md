---
title: Replay and the 3D scene
parent: Race analysis
nav_order: 52
---

# Replay and the 3D scene

Play your laps back together, like a race, and watch where one car pulls ahead. Everything you see in the 3D view of the **Race analysis** tab is described here: the driven lines, the colours painted on the track, the cars and the labels.

![Cause map with the cars lined up 40 m before a corner: coloured track, two cars and the flag post](assets/img/en/race-replay-lined-up.webp)

## The replay clock

One clock drives every lap: seconds of the **reference** lap. The engine
advances it every frame while playing (by frame time × replay speed); at the
end it goes back to 0 when **Loop** is on, otherwise it stops. The clock is
deliberately not part of the store, so the sidebar does not re-render every
frame; the HUD and the charts subscribe to it and update at most once a
frame.

**The replay's length** is the longest any lap runs on the clock: each lap's
time (minus its offset in *Lined up*), or the reference's time in *Side by
side*.

## The transport bar

Under the view, left to right:

| Control | Does |
|---|---|
| ⏮ | back to the start (also **Home**) |
| ▶ / ❚❚ | play / pause (also **K**) |
| speed | 0.25×, 0.5×, 1×, 2×, 4× |
| scrub slider | sets the clock directly, in 0.01 s steps |
| clock | `time / length · metres`: the clock as a lap time, the replay's length, and how far along the reference the reference car is |
| *From the line* / *Lined up* / *Side by side* | the replay mode (below) |
| **Line up here** | puts every car where the reference is now, and carries on from there |
| **Loop** | start again at the end (on by default) |
| **Charts** | the distance charts under the bar |

The buttons are disabled until laps are loaded (one lap is enough to replay
it; comparisons need two).

## Replay modes

How each lap's own time follows from the clock:

| Mode | Each lap's time | What it shows |
|---|---|---|
| **From the line** (`start`) | the clock itself | every lap from its own start: a race between them, the gap growing as it did on track |
| **Lined up** (`anchor`) | the clock plus the lap's offset | every car on the same spot at the same moment, then let go - what happens from that point on, not from the start of the lap |
| **Side by side** (`locked`) | the time at which the lap reached the reference's current distance | every car held at the reference's distance all lap: speeds and inputs compared metre by metre |

Use it when:

- **From the line**: you want to see who is ahead and how the gap grows.
- **Lined up**: you want to know what happens in one corner or on one straight, with everyone starting level there.
- **Side by side**: you want to compare what the drivers do with pedals and wheel at the same place on the course.

**Offsets in *Lined up*:** for an anchor at `s` metres along the reference,
each lap's offset is its own time at `s` minus the reference's time at `s`,
both read from the aligned laps (see
[one distance axis](race-corner-analysis.md#one-distance-axis)). A lap that
does not cover `s` keeps offset 0. Choosing *Lined up* from the mode buttons
anchors at the reference's current distance.

A white post with a flag (14 m tall) marks the anchor in *Lined up* mode.

### Lining up

| Action | Anchor | Clock |
|---|---|---|
| **Line up here** | where the reference is now | unchanged |
| Shift+click on the charts | the clicked metre | 1.5 s before the reference reaches it |
| a finding in *Where to improve*, a numbered badge on the track, a row of *Corner by corner* with a finding | 40 m before where the finding's cause begins | 1.5 s before that point; then plays |
| a car-control event, a hit's label | 40 m before the event | 1.5 s before; then plays |
| a lap in the course statistics | as its finding or event | as above, with that lap focused |

Looking at a finding also frames it with the camera - a ball around the
middle of the finding's range, radius the larger of 40 m and half its length
plus 30 m (60 m for an event) - unless the camera is chasing a car.

### Chase camera

⌖ in the lap list makes the camera follow that car: 2.5 + 4 × car size metres
behind it and 0.9 + 1.1 × car size metres above, looking along its direction
of travel, pitched down to the car, eased (20% of the way each frame) so it
does not shake with every wobble. ⌖ again releases it. The chased car is
drawn a little lighter, with a white ring on the ground, and its card is
highlighted.

## The View section

| Control | Default | Does |
|---|---|---|
| **Lines** / **Time map** / **Cause map** / **Mistake map** / **Helped or hindered** | Time map | what is painted along the track (below); *Lines* paints nothing |
| legend | - | *gains ↔ loses* for the time map, the cause colours for the cause map, *few laps ↔ most laps* for the mistake map |
| **Driven lines** | on | each visible lap's line in its colour |
| **Cars** | on | the cars, and the HUD cards' sources |
| **Tyres & suspension** | on | tyre temperature, slip rings, suspension pushrods and other per-wheel glyphs, and roof lamps on the cars |
| **Labels** | on | corner names, numbered badges, hit labels, the mistake map's corner labels |
| **Track from the laps** | on | a road surface for a course with no extracted model (hidden while a course model is loaded) |
| **All values on the cards** | off | every channel listed on each HUD card |
| **Real car shapes** | on | each car in the shape of its counterpart (see [The cars](#the-cars)); off: the open single-seater, which hides nothing of the telemetry |
| **Car look**: *As in the game* / *Lap colours* | As in the game | (cars from a car file) each car in the game's own paint, decals, glass and tyres; or its paint plain in its lap's colour, no decals, so the laps are told apart |
| **Car size** | 1× | 1× to 10× in steps of 0.5; 1× is the car's real size, as long and wide as it is in the game. Nothing but this slider changes it |

## Driven lines

Each visible lap's path through its own samples, in its colour, drawn
0.12 m below the recorded position (a car's recorded position is its
reference point, 0.28 to 0.47 m above the road on extracted Forza courses).
A point is kept every 1.5 m; with more than 10 laps visible, the laps not
looked at keep one every 6 m (every vertex goes to the GPU every frame).

## The maps

All three are ribbons along the **reference** path, 0.2 m below the
recorded positions, one quad per 2 m grid step.

### Time map (`where`)

For the focused lap: seconds gained or lost per metre against the lap it is
compared with at that point (the best of its class, or for the reference the
quickest other lap through each segment), from the change of the aligned
delta per grid step, smoothed over ±10 m. Red where it loses time, green
where it gains, grey in between; the colour scale is the 95th percentile of
the absolute values, so spikes are clipped and most of the lap is in range.
6 m wide.

### Cause map (`why`)

For the focused lap: each loss painted over the range where its **cause**
is (not where the time shows), coloured by the cause's group, the costliest
finding winning where two overlap. Width `3 + 9·√(cost / biggest cost)`
metres; where nothing was lost, a grey 2 m strip. The finding selected in
*Where to improve* is painted white.

| Group | Colour | Findings |
|---|---|---|
| braking | orange | driver losses in the braking phase |
| entry | magenta | driver losses on the way in and through the middle |
| exit | blue | driver losses on the way out |
| straight | yellow | driver losses on the straight |
| car | grey | what the car explains |
| context | dark grey | the situation (a race start against a flying lap) |

### Helped or hindered

The focused lap's stretches where something helped it (green: the rear wing open), hindered it (red: standing water, damage, the pit limiter) or does both (yellow: ABS and traction control cutting in, a car less than a second ahead). Where two overlap, what hinders is drawn. See [What helped or hindered](race-control-events.md#what-helped-or-hindered).

### Mistake map

How many of all the laps (of the classes picked in the course statistics)
made a mistake at each metre - of every kind, or only the one picked in the
statistics. Each lap counts once per metre; each mistake's range is widened
by 6 m either side so a short one shows. Width `3 + 10·(laps / most laps)`
metres and a colour from dim brown to bright orange; grey 2 m where no lap
made one. See [Course statistics](race-course-statistics.md#the-mistake-map).

## Track from the laps

For a game whose course has not been extracted, a road is drawn under the
lines: as wide as the laps spread across the reference (lateral offsets
within 25 m count) plus 2 m either side, at least 4 m either side of the
reference line, smoothed over ±8 grid points (±16 m), in asphalt grey with
light edge lines, 0.3 m below the recorded positions. Hidden while a course
model is loaded in **Level**.

## Hits and crashes on the track

Every visible lap's hits and crashes (see
[Car control events](race-control-events.md#hits-and-crashes)) are marked
where they happened, whenever lines or cars are drawn: a spiked star - red
for a crash, amber for a hit - standing on a post, with a ring in the lap's
colour at its foot, sized with the car size (crashes larger). As a car
passes the moment of a hit, a shock ring spreads from it for 0.8 s.

## Help mode

The **?** button at the top of the sidebar, or `Shift+F1`, turns on a key to
every colour on screen, on all three tabs ([`HelpPanel.tsx`](https://github.com/Holdi601/3DHeat/blob/main/src/ui/help/HelpPanel.tsx),
[`RaceHelp.tsx`](https://github.com/Holdi601/3DHeat/blob/main/src/ui/race/RaceHelp.tsx)). The choice stays in this browser.

- **The key** in the corner of the view lists the colours for the tab and mode in
  use. Each ramp comes from where the view gets it, so a heat ramp you edited shows
  as edited. On the race tab, only what the loaded laps carry is listed.
- **Each car's card** gains a table of what is drawn on its wheels, by name, with
  each wheel's value in the colour it is drawn in.
- **The car in focus** gets a label at each wheel saying the same, placed out at the
  corners. Hidden while the car is too small on screen for them to fit.

## The cars

**Each car in its own shape**, at its real size, and with a car file that
holds the game's images, **in its own paint**. The shapes come from a car file,
made once on the machine the game is on:

```
python -m heat3d_gamefiles cars -o forza.h3dcars
```

Without one, each car is drawn as **the viewer's own car** of its kind and era:
saloon, coupé, hatchback, estate, sports car, supercar, muscle car, off-roader,
pickup, van or microcar, each as a classic (before 1980), of the 80s and 90s, or
modern ([`carBodies.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/race/carBodies.ts)). Those are built here from
general proportions: no logos, no model names and nothing from any game's files,
so they ship with the viewer. The kind comes from the car's name, the era from
the year in it; a car with neither is taken from its class. About a hundred
real generations are known by their published length, width, height and
wheelbase ([`carSpecs.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/race/carSpecs.ts); a line each, rounded), so a
1990s 3 series gets that car's size and stance, still as a plain shape with no
badge or grille.

The car file is made on your own machine from your own copy of the game (see
[the extractor's `cars`
command](https://github.com/Holdi601/3DHeat-GameFiles/blob/main/docs/commands.md#cars)):
Forza with `heat3d-forza-maps cars`, Assetto Corsa with `heat3d-ac cars`. It
holds each car as the game draws it: every level of detail the game has, the
finest whole, the body and the four wheels apart, and each face's material
(paint, glass, lamps, tyres, rims, chrome, trim). **Load car file...** in the
view settings, or dropping the file on the race tab, loads it; it stays in this
browser. Only the list of cars is read at once: a car's shape is read from the
file the first time a lap is drawn as that car. It holds the game's shapes, so
it is not something to pass on, and the viewer ships none.

A car's wheels, and so how high it stands, are its true size where your laps
can say: Forza's tool measures each tyre from the laps you recorded in that car
(speed over wheel spin on straight, steady stretches where no tyre slips, the
median of many, front and rear apart), and the lap's tooltip then says the size
was measured from your laps. A car you have not driven gets an estimate from
its shape.

Which car stands in for a lap's is worked out from what is loaded each time and
never stored, so a car with no counterpart today gets its own as soon as a newer
file has it ([`carMatch.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/race/carMatch.ts)):

| Lap's car | Drawn as |
|---|---|
| its number is in the file for the same game | that very car |
| same make, and a word of the model in the name | that model, nearest in years |
| same make, same generation | that make's car nearest in years |
| anything else, with a car file | the same make's nearest if there is one, else the same kind of body, nearest in years |
| an open-wheel car, by its name | the single-seater below |
| none of the first two, and the viewer knows the car by its size | the viewer's own car at that real car's size, with or without a file |
| anything else with no file | the viewer's own car of that kind and era |

So a lap in another game's 1990 BMW 3 series shows a BMW of about that year, and
a car newer than the file shows its nearest relation until the file is made
again. A lap's tooltip, and the line under the car size for the focused lap, say
what it is drawn as and how near that is.

The viewer's own cars have dark windows. A car from a car file is drawn as the
game draws it (**Car look** *As in the game*): a file of version 3 carries the
game's images, so the paint shows the car's default livery, numbers and logos
lie on it as decals (cut out round their edges), the glass is see-through by
its image's own alpha, and tyres, rims and the rest wear their images; a file
without images (version 2) draws each material in its own colour. *Lap colours*
paints the body plain in the lap's colour instead and leaves the decals out;
glass, tyres and rims stay as in the game. Either way its tail lamps light up
as it brakes, and with *Tyres & suspension* on its tyres take their
temperature colours below (over the tyre's image, brightened so a black tyre
shows them). Its own wheels turn with the steering and roll along with the
car. The GPU draws these cars: each level of detail is built
once and put on the graphics card a slice a frame by the renderer that draws it,
so a finely made car never holds up a frame, and a level is shown only once all
of it is there (no car with pieces missing) ([`carDraws.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/race/carDraws.ts)). Each car is drawn at the level of detail its size on
screen calls for: the finest from about 400 pixels long (a chase camera's
view), each next level at half that size, or where the game itself
switches when the file gives the game's distances. A car keeps its level until
its size is a tenth past the switch, so it does not flicker between two. Until
the level it needs has arrived, a car is drawn at the one it had (for its first
moment on screen, at none). A car whose data cannot be read is left out and
named in the browser's console.

A car's images go into **one atlas per car** (up to 2048 pixels a side, with
mip levels so a small car reads the smaller levels; its normal and
roughness/metal maps into a surface atlas of half that size beside it), made off the page's
thread straight from the file at the images' places in it, and put on the
graphics card a slice a frame by WebGPU, WebGL2 and the app's viewport alike
([`carSkin.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/race/carSkin.ts), [`figureSkins.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/render/figureSkins.ts)). Every lap of the same
car, and cars that draw the very same images, share one atlas. Only the
levels of detail used for a car at least about 150 pixels long carry the
images; smaller cars, and any car until its atlas has arrived, are drawn in
their materials' colours (a textured material's colour is its image's
average), without their decals, which would only be patches of colour. The atlases share the figures' memory budget: past it, atlases not
drawn for a while go first, and a car waiting for room keeps its colours.

An older car file (version 1: one low-detail shell a car, one colour all over)
still loads; make it again for the cars' full shapes, and with a tool that
writes version 3 for their paint. With one, and with the
viewer's own cars, the wheels, tail lights and lamps are drawn as on the
single-seater. The telemetry glyphs below are drawn on every car; the pushrod
runs up the outside of the wheel, where it can be seen, and the wishbones are
left out.

**The single-seater** is an open-wheeler in the lap's colour, so the front is
obvious from any angle and nothing hides the wheels: tub, engine cover, sidepods, cockpit
with a helmet, halo, floor, front and rear wings; four round wheels, the
fronts turned by the steering (up to 0.5 rad at full lock), each on two
wishbones with upright, track rod (front) or drive shaft (rear), and a
pushrod. The model is lowered 0.3 m from the recorded position so its wheels
sit on the road, and scaled by **Car size**.

**The body moves on its springs**: when the lap carries all four
suspension travels, each corner drops by its travel (exaggerated to 0.12 m
from full droop to full bump so it shows from a chase camera), and the body
sinks, pitches and rolls on the plane through the four.

**What is drawn from the telemetry** (with *Tyres & suspension* on) follows
the [channel table](race-charts-and-hud.md#the-channel-table):

| Glyph | From | Drawing |
|---|---|---|
| tyre colour | `tireTemp` | the tyre itself, blue cold → cyan → green working → yellow → red hot, over 40-130 °C |
| slip ring | `slipRatio`, `slipAngle`, `combinedSlip`, `slipIndex` (the largest) | a ring on the ground under the wheel, green with grip in hand, amber at 0.66, red at 1 (the edge of grip as the game reports it); faint below 0.3 |
| suspension bar | `suspension` (0..1) | the pushrod coloured by travel: blue extended, white mid, red compressed |
| brake glow | `brakeTemp` (100-900 °C) | a disc on the wheel's outer face, dark to orange |
| wear band | `tireWear` (0..1) | a band round the tread edge, white new → red worn |
| load bar | `wheelLoad` (0-12 000 N) | a post beside the wheel as tall as the load |

Brake lights (rain light and wing endplates) light with the brake pedal. Each
`lamp` channel that is on (above half its range) lights a lamp over the
airbox in its colour: ABS acting, traction control acting, DRS, pit limiter,
handbrake, in the air.

**In a crowd** (more than 10 visible), the cars not looked at are drawn
plain: body, wings, wheels and brake light only.

## Labels

Pinned to the track and placed every frame from the camera's projection
(off-screen or behind the camera, hidden). With **Labels** on:

| Label | Where | Click |
|---|---|---|
| corner names (`T1`, `T2` …) | over each corner's apex on the reference | line the cars up just before the corner, bring it into view and play through it; the same badge again shows the whole track |
| numbered badges 1-5 | the focused lap's five biggest driver losses, at the middle of each cause's range, bordered in the cause colour; hover for title and cost | line up and replay that finding |
| hit / crash labels | over each burst of the **focused** lap: "Crash −45 km/h" / "Hit −12 km/h"; hover for the full description and tip | line up and replay the impact |
| mistake-map corner labels (instead of corner names and badges, when the map is the mistake map) | each corner's apex: "T3 · 5/40 early braking" (the most common mistake, laps that made it / laps that drove the corner), "T3 · 5/40" when one kind is picked, "T3 · clean" when none; hover for the corner's losses and its five most common mistakes | open or close that corner in the course statistics |

## Mirrored worlds

The viewer's world is right-handed with Y up: seen from above, a car whose
direction of travel `atan2(dx, dz)` grows is turning left. A game with a
left-handed world would come out mirrored, every right-hand bend drawn as a
left-hand one, course and laps alike. Forza keeps such a world: its laps and
courses are [turned while they load](axes-units-and-time.md#older-files-in-mirror-image),
so there is nothing to switch. Its steering, sideways load, slip and wheels
are the car's own left and right and stay as the game sent them.

The same way round, without asking the laps, come Assetto Corsa, ACC, AC EVO,
BeamNG and iRacing. For every other game the laps say so themselves
([`handedness.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/race/handedness.ts)):
walking each lap a few metres (3 m) at a time, the turning of its path is
compared with the outside-suspension compression (`suspension.FR` minus
`suspension.FL`) and, without suspension, with the steering (positive to the
right in every adapter). A lap that turns less than π in total says nothing;
evidence counts when it exceeds 2% of the turning. The laps vote; a tie is
"cannot tell".

When the laps' verdict disagrees with the current axis inversion (an odd
number of inverted axes in **Camera & scene → Invert world axis**), the
**Laps** section says so under the list:

- the game is mirrored and nothing is inverted: "These laps steer right where
  the course is drawn bending left …" with **Invert X**;
- axes are inverted but the laps are not mirrored: "The inverted axes draw
  these laps mirrored …" with **Reset the axes**.

Only the drawing changes - a reflection folded into the view matrix; the data,
the analysis and every coordinate the tools show stay the game's own. The
inversion is kept in the browser, for each game. The analysis names bends left
or right by the same measurement (when the laps cannot tell, the world is taken
as the right way round).

## For developers

Code: [`src/race/replay.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/race/replay.ts),
[`src/race/scene.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/race/scene.ts),
[`src/race/glyph.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/race/glyph.ts),
[`src/ui/race/RaceBar.tsx`](https://github.com/Holdi601/3DHeat/blob/main/src/ui/race/RaceBar.tsx) (`Transport`),
[`src/ui/race/RaceLabels.tsx`](https://github.com/Holdi601/3DHeat/blob/main/src/ui/race/RaceLabels.tsx).

### Car files

In a session the host shares only the cars its laps are drawn as: the server takes each out of the file as a piece of
its own (`native/crates/session/src/pieces.rs`) with a list of every car's name, and the member's viewer puts them
together as a car file with those cars in it
([`carPieces.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/race/carPieces.ts)).

A car file (`.h3dcars`) starts with 8 bytes of magic, a little-endian uint32
header length and the header as UTF-8 JSON, padded with spaces to 4 bytes
([`carPack.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/race/carPack.ts)).

- `H3DCARS1` (version 1): the whole file gzipped; each car one shell of int16
  millimetre positions and uint16 faces.
- `H3DCARS2` (version 2): header `{format: "heat3d-cars", version: 2, game,
  source, cars}`. Each car: `key`, `ordinals`, `make`, `model`, `year`,
  `height`, `length`, `wheels` (x, y, z, radius: FL, FR, RL, RR; metres, x
  right, y up, z forward), `lights`, `wheelSize`, `materials` (`name`, `kind`:
  paint, glass, light, taillight, tyre, rim, chrome, trim, interior, other;
  `colour` sRGB 0-1, `alpha`), `lods` (finest first, optional `distance`; each
  `parts` with `role` body or wheel, `wheel` 0-3, `pivot`, `pieces`) and its
  data: `dataAt`/`dataBytes` (one gzip member in the file), `rawBytes` (after
  the gzip). A piece is at most 65,535 vertices: `vertexAt` (int16 mm x, y, z),
  `normalAt` (int8 x, y, z, or -1), `faceAt` (uint16 triangles), `faces`,
  `groups` ([material, face count] in face order); offsets are into the
  car's data after its gzip.
- `H3DCARS3` (version 3): version 2 plus the game's look. A piece adds `uvAt`
  (float32 u, v a vertex, 4-byte aligned, v 0 at the image's top; -1 none) and
  `uv2At`. A car adds `images`: `{at, bytes, mime: "image/jpeg" | "image/png",
  width, height}`, `at` a byte offset into the file itself (outside any gzip);
  identical images of several cars are stored once and listed by each. A
  material adds `texture` (base colour), `normalTexture`, `mrTexture` (G
  roughness, B metal), each an index into the car's `images`; `alphaMode`
  (`OPAQUE`, `MASK` with `alphaCutoff`, `BLEND`; absent: glass blends, the
  rest is opaque), `doubleSided`, `roughness`, `metallic`, and `uvSet` (0: `uvAt`,
  1: `uv2At`). Kind `decal` is a livery's number, logo or stripe (`MASK` or
  `BLEND`). A textured material's `colour` is its image's average, what a far car is
  drawn in. A textured part draws its image alone, never times its colour.

A file is refused whole when an offset runs past the file or the car's data,
a piece is over 16 bits, a group points past the materials, or a material's
image is not in its car's list; an unknown kind or alpha mode (a newer tool's)
is read as `other` or as none given. Normal and roughness/metal maps, and the
materials' `roughness` and `metallic`, go into the figures' surface atlas
beside the colour atlas and light the textured parts per pixel, as on the
pack models' figures; untextured parts are lit from their vertex normals,
`roughness` setting their shine.

### What a car is at a moment

`stateAt` interpolates each channel between the two samples around the
lap's time. Channels that step (gear, flags) take the nearest sample.
A lap that has finished parks on the line.

**Heading.** The direction of travel comes from positions a few metres
apart (at least 2 m either side, so a wobble does not turn the car). The
body's heading comes from the game's yaw only once it is fitted to the
direction of travel - sign and offset, by circular mean over samples faster
than 10 m/s (at least 20) - and only if it then agrees with it (circular
variance under 0.05, about 18° of scatter); otherwise the body points along
the direction of travel. That keeps a slide visible (body and travel apart)
without trusting a game's angle convention.

**Steering and sides.** Which way a positive steer turns the car, and on
which side the game's right-hand wheels belong, are measured from the lap:
the steering against the turning of the path, and which side's suspension
compresses on the outside of turns (without suspension data, the world is
taken as the right way round).
