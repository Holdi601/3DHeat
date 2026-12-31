---
title: Camera and controls
nav_order: 14
has_children: true
---

# Camera and controls

You fly through the scene like a bird: **W A S D** to move, drag the mouse to look. Use this page to fly, to jump to a top or side view, and to read exactly where the camera is.

## Fly in 4 steps

1. Click once on the view so it has the keyboard. That first click only gives it the focus; it picks nothing.
2. Hold **W** to fly forward, **S** back, **A** and **D** sideways, **Space** up, **Q** down.
3. Hold the left or right mouse button and drag to look around. Turn the mouse wheel to zoom toward the pointer.
4. Press **F** to frame the action again, or **Shift+F** to frame everything.

The camera is a free-fly camera with a perspective and a parallel projection, preset views, a typed pose, and depth of field. Its settings are in the **Camera & scene** panel at the bottom of the sidebar (also shown in the Race analysis and Match tabs). The implementation is [`camera.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/render/camera.ts).

## Flying

| Input | Effect |
|---|---|
| `W` `A` `S` `D` or the arrow keys | Forward (along the view, including its pitch), left, back, right |
| `Space` or `E` | Up (world up) |
| `Q` or left `Ctrl` | Down. Left `Ctrl` can be swapped for `Z`, or left out, under **Fly down with** - `Ctrl+W` closes the tab in most browsers ([why](keyboard-reference.md#ctrl-w)) |
| `Shift` (held) | 6× faster |
| left `Alt` (held) | 15% speed |
| Drag with the left or right mouse button | Look around. The pointer is locked while dragging, with the mouse's raw movement where the browser offers it. A single movement event far larger than the ones before it - the browser's own glitch under pointer lock, which used to throw the view straight up into the sky - is ignored, as is the jump the pointer makes when the lock begins. |
| Mouse wheel | Zoom toward the pointer: the camera moves along the line through the pointer, a fifth closer per notch (a quarter further out), so what is under the pointer stays there. In parallel mode it zooms about the pointer, ×1.25 per notch |
| `Shift` + mouse wheel | Fly speed ×1.5 per notch (perspective). **Mouse wheel** in the panel can swap the two |
| `F` | Frame the action: the dense part of the data ([Framing](#framing)). Not with `Ctrl`, `Alt` or `Cmd` held |
| `Shift+F` | Frame everything: the full extent of the data |
| Click (without dragging) | Show what is under the pointer ([Inspecting the view](#inspecting-the-view)). The click that gives the view the focus shows nothing |
| Double-click | Turn to look at that spot (in a [parallel view](#in-a-parallel-view): slide it to the middle). The first click's pick card is closed again |
| Touch or pen | One finger or the pen looks around, two fingers pinch to zoom toward their middle |
| `Shift+C` | Copy the camera's position, yaw and pitch. `Shift` because a stray `C` overwrote the clipboard |
| `G` | Go to a typed point |
| `Esc` | Close the pick card (and stop following a unit) |

### While following a unit

When the camera follows a unit in a replay ([Match replay](match-replay.md)), the flying keys do something else:

| Input | Effect |
|---|---|
| Wheel, `W` / `S` | Closer to the unit / further away (higher / lower in the satellite view) |
| `Shift` + wheel | A bigger or smaller circle in which one sees the unit through walls, down to off |
| `A` / `D`, `Q` / `E` | Orbit around the unit (chase and orbit views) |
| Drag | Look around the unit (cockpit: look around inside) |
| `V` / `Shift+V` | Next / previous camera view |
| `Esc` | Stop looking at the second unit first, then stop following |

Moving keys add up with a [gamepad](gamepad.md); see the [keyboard reference](keyboard-reference.md) for everything else. The keys fly the view only while it has the focus: click it first. The line of key hints under the view says *click the view to give it the keys* until it has them (in the new layout this line stands in the view only in your first session; after that the keys are under **?** in the top bar, and the speed read-out shows only while the camera flies or on the **Views** page). Keys are ignored while a text box, a drop-down, an editor or a dialog has focus. Pitch is clamped just short of straight up and down.

### In a parallel view

The isometric, top and elevation views ([Preset views](#preset-views)) are moved like a map. None of the inputs tilts the view, so an isometric view stays isometric and a top view keeps looking straight down. The keyboard overview (`F1`) lists these first while such a view is on, and the hint line under the view says them too.

| Input | Effect |
|---|---|
| Drag with the left (or middle) mouse button | Move the map: the ground under the pointer stays under it. No pointer lock, so the pointer stays where it is |
| Drag with the right mouse button | Turn the view about what is under the middle of the picture, keeping the tilt |
| Mouse wheel, trackpad pinch | Zoom toward the pointer, ×1.25 per notch |
| Sideways scroll (two fingers on a trackpad, a tilting wheel) | Move the map left and right |
| `W` `A` `S` `D`, arrow keys | Move the map up, left, down, right (0.6 view heights a second) |
| Double-click | Slide that spot to the middle of the view |
| `Ctrl` + mouse wheel | Cut away the front ([The cut](#the-cut)). A trackpad pinch also reaches the page as a wheel with `Ctrl`, but with no key pressed: that one zooms. In a parallel view `Ctrl` does not fly down (`Q` still does) |
| Touch or pen | One finger or the pen moves the map, two fingers pinch to zoom, move together to pan, and twist to turn. With a drawing tool in hand one finger or the pen draws instead ([Pen and finger](tactics-board.md#pen-and-finger)) |
| Gamepad | The left stick pans, the right stick turns about the middle |

Following a unit in a parallel view, the follow places the camera: drags and `A` / `D` turn the view about the unit, the wheel and `W` / `S` zoom, and the tilt stays the preset's. A member of a [session](multiplayer.md) following the host gets the host's projection and zoom with the position, so a host in the isometric view is followed in the isometric view.

### The cut

A parallel view shows no depth, so whatever stands in front hides what is behind it, however far the camera moves. The cut takes the front of the scene away: a plane square to the view, in front of which nothing is drawn. Open it with **Cut** on the **Parallel view** badge (bottom right), or hold `Ctrl` and turn the wheel over the view, a twenty-fifth of the view's height per notch.

- **How deep to cut** counts from the front of what is in view (the level and the action inside the picture), so the first notch already reaches what you see. The plane then stays where it is in the world: panning and zooming do not move it, turning turns it with the view about the middle, and a followed unit takes it along.
- **How much to keep behind the cut** (off by default) also leaves out everything further than that behind the plane, so only a slice is drawn.
- It cuts everything drawn the same way - the level, every heat display (spots, paint, cloud, lines), figures, tracks, labels and the native viewport - because it is the projection's own near and far plane. What it takes away is treated as not there: no label, no pick, and the heat under a click no longer counts its rows.
- While a cut is on the badge says how deep in orange, and a dashed orange line on the view shows where the plane passes through the scene's box (the slice's back plane fainter). **No cut**, or backing the wheel out past the front, ends it; so does leaving the parallel view. On the race analysis the cut is measured on the laps' track (and the course's level, where one is loaded), so a car hidden behind a hill or a bridge shows. In a session with the view in sync the cut is shared like the other view settings: everyone in a parallel view gets the same depth and slice, counted from the front of what they see (the same cut when they follow the host's camera).

### Zooming with the wheel

The wheel zooms toward what is under the pointer. That is the level's surface where a level is loaded, and otherwise the floor of the action ([Framing](#framing)). Each notch brings the camera a fifth closer along the line through the pointer, down to 25 cm. The wheel only zooms: the fly speed stays where it is (it once changed with the distance, so every zoom also moved the speed, two jobs on one wheel). Set the speed with `Ctrl`+wheel (Ctrl held on the keyboard), which only does that; the new speed shows a moment in the middle of the view and the speed readout lights up. `Shift` and `Alt` never change what the wheel does: they are held to fly fast or slow, and a zoom made while flying fast once turned into a speed change (it was `Shift`+wheel until 2026-12-20). A trackpad's pinch arrives as a wheel with Ctrl but no key down, and zooms. Long ago the wheel only set the fly speed, as in the games' free cameras; and the **Mouse wheel** setting (*Zooms* / *Sets fly speed*) swaps the two for anyone who wants the old behaviour. The choice is kept in this browser.

### Framing

A recording's full extent is often the wrong thing to show first. A War Thunder ground battle reaches out to airfields 15 to 20 km from the fight, and framed whole the battle is a dot. So the first view of a load, **F**, **Frame the action** and the preset views frame the *action*. The ground is cut into a 64 × 64 grid, and the busiest cells are taken until they hold nine tenths of the rows. Small dense clusters far from the main one, like an airfield where aircraft stand, are dropped. The box is drawn round the rows that remain, with its height set by their 2nd to 98th percentile. Where the data has the canonical **Event type** column, the fights alone (hits, damage, kills, deaths) decide where the action is. **Shift+F** and **Frame everything** frame the full extent.

With a level loaded and no data, **F** and the preset views frame where the level's triangles are: the box that holds 99 % of them, placed copies counted by their triangles. A racing course's horizon ring tens of kilometres across, or a landmark far out on a city's skyline, would make the play area a speck in the middle of the picture. **Shift+F** frames the whole level. Nothing is cut off: the whole level is drawn either way.

A mode switch keeps the camera. The figure overlay, a team line-up and a time shift replace the loaded data with data made from it, and the view stays where it was. Only a new load frames again. Each workspace keeps its own camera too: the vehicle turntable and the race tab's laps no longer leave the heat view's camera beside a figure or a car.

## Camera & scene panel

![The Camera & scene panel: Projection, Preset views, Field of view buttons, Fly speed and Pose](assets/img/en/camera-panel.webp)

### Projection

**Projection**: *Perspective* (default) or *Parallel*.

*Parallel* (orthographic) removes foreshortening, so two hotspots of equal density read as the same size anywhere in the frame - the comparison a map heatmap exists to support - and it is what makes an isometric view isometric. In parallel mode the mouse wheel zooms about the pointer, a quarter per notch (there is no forward motion that changes scale), and the [speed display](#fly-speed) gives way to a **Parallel view** badge with a **Back to 3D** button, so the projection is never on without a sign of it. The **Look straight down** button over the view lights up while the parallel view is on, and a second press goes back to 3D. `W` `A` `S` `D` pan the picture (forward is up the screen, not along the view axis, which would change nothing you can see); a camera-view button in the side panel gives the view the keys, so they work right away, and the line under the view says so and `Space`/`E`/`Q` move up and down, at 0.6 view heights a second whatever the zoom; `Shift` and `Alt` still speed up and slow down. The parallel view also draws what lies behind the camera's position, as far back as the scene reaches, so flying down or zooming in never slices the ground off at the camera. Mouse, touch and the cut: [In a parallel view](#in-a-parallel-view).

**Switching keeps the subject the same size.** A parallel projection has no field of view, so its frustum height is unrelated to the camera's distance; flipping naively either zooms wildly or shows nothing. Going to parallel sets the frustum height to what the perspective camera covers at the focus distance (2 × distance × tan(fov / 2), the focus distance being the distance of the last framing). Going back restores the perspective pose you left, at the same apparent scale, rather than wherever the parallel view wandered.

### Preset views

| Group | Buttons | Orientation |
|---|---|---|
| **Isometric** | **NE**, **NW**, **SE**, **SW** | Parallel, pitch -35.264° (= atan(1/√2), the angle at which all three axes project to the same length), yaw -45°, 45°, -135°, 135°. Four corners, because a single one always hides half the map behind whatever is nearer. |
| **Elevations** | **Top**, **Bottom**, **Front**, **Back**, **Left**, **Right** | Parallel. Top looks straight down (pitch -89.9°), Bottom straight up, Front along -Z (yaw 0°), Back along +Z (180°), Left along -X (-90°), Right along +X (90°). |
| | **Back to perspective** | Return to the perspective pose you left. Disabled in perspective. |
| | **Three-quarter view** | Perspective, yaw -35°, pitch -28°. |

Every preset switches the projection itself - under perspective a "top view" still converges towards a vanishing point and equal areas stop reading as equal - and frames the action from that direction. The **Parallel view** badge says so and leads back.

### Field of view

**Field of view** - the vertical angle. Default 65°, 10-140° on the track (179° with the handle), with buttons **Flat 20°**, **Long 35°**, **Normal 50°**, **Wide 65°**, **Very wide 90°**. Narrow flattens perspective and reads more like a parallel projection; wide exaggerates depth and makes distances hard to judge. It stays live in parallel mode, where it sets the scale the switch back solves for and the distance **Frame** uses.

### Fly speed

**Fly speed** - world units (metres) per second at full throttle. Default 120; on every load the action's horizontal extent / 12 (twelve seconds to cross what is framed, see [Framing](#framing)). Logarithmic, 0.02-20,000 (200,000 with the handle; the handle changes it by ratios, not amounts). `Ctrl`+wheel multiplies or divides it by 1.5 per notch, within 0.02-200,000; zooming leaves it as it is.

The same value is shown at the bottom right of the view (perspective only): the speed in m/s or km/s and the time it takes to cross the data (or the level, when a 3D level is loaded) at that speed. Drag it up or down to change the speed.

### Near and far

**Near** (default 0.05) and **Far** (default 40,000) clip distances. Both are recalculated from the data on every load (near = 5 cm in the data's units, far = extent × 12), and far is widened, never narrowed, by a 3D level that is larger ([Levels](levels.md#what-a-level-does-for-the-heat)). The depth buffer is **reverse-Z** in 32-bit float ([Depth and culling](depth-and-culling.md#the-depth-buffer)): its precision does not depend on the near plane, so the near plane stays centimetres from the eye and the ground or a wall right in front of the camera is never cut, while two surfaces a metre apart 20 km away still do not fight. That is every WebGPU view, and WebGL2 wherever the browser offers clip control (`EXT_clip_control`, current Chrome and Edge among others). Without it WebGL2 falls back to the classic layout, whose precision goes with the ratio of far to near: there the near plane actually used is at least far / 100,000 (at most 10 m for a streamed world), and seen from outside the scene or high above its ground it moves out to 2% of that distance, so water and shore do not flicker. The box shows the value set either way.

### Other controls

| Control | Default | Meaning |
|---|---|---|
| **Invert Y** | off | Inverts mouse look up/down. |
| **Depth of field** | off | See below. |
| **Gamepad** | enabled | See [Gamepad and HOTAS](gamepad.md). |
| **Pose** | | See below. |
| **Inspect** | | The camera readout, click-to-pick, the yaw convention and *Go to a point*; see [Inspecting the view](#inspecting-the-view). |
| **Mouse wheel** | Zooms | *Zooms* toward the pointer, `Ctrl`+wheel sets the fly speed; *Sets fly speed* the other way round. Kept in this browser. |
| **Frame the action (F)**, **Frame everything (Shift+F)** | | Fits the action ([Framing](#framing)), or the whole extent, to the view (in the Race analysis tab: the laps), keeping the current direction. The camera is placed at r / tan(fov / 2) from the centre, r being half the diagonal of the box. |
| **Grid**, **Show the axes** | on, off | A ground grid with a 1/2/5 × 10ⁿ spacing of about 1/40 of the data's span (extending to 1.5 × the data, between 8 and 120 grid steps), and coloured axes. |
| **Invert world axis** X, Y, Z | off | See below. |

### Pose

Five number boxes - **X**, **Y**, **Z** and **yaw °**, **pitch °** - that follow the camera while none of them has focus. Type a value and press `Enter` (or leave the box) to move the camera there. **copy** puts `pos X Y Z · yaw A · pitch B` on the clipboard (with `(game yaw)` after it when that convention is chosen). Flying is how you explore; coordinates are how you reproduce a view. They are the same numbers as the [camera readout](#camera-readout): the data's own coordinates, including when an axis is inverted, and the yaw in the chosen [convention](#yaw-conventions).

### Invert world axis

**Invert world axis X / Y / Z** draws the world with that axis reversed. The games 3DHeat reads come out the right way round by themselves. A table of your own from a game that keeps a left-handed world comes out mirrored in this right-handed viewer - right-hand bends drawn as left-hand ones - and inverting X or Z puts it back. **Only the drawing changes**: the data, the analysis and every coordinate the tools show (pose, ruler, slice) stay the game's own. The view flips in place, keeping you looking at the same spot. The choice is **kept for each game** (tables that name no game share one), in the browser (`localStorage` key `heat3d.mirror.games`); the one choice for every game that earlier versions kept is dropped, with a note if an axis was on. Compare the load-time [flips](axes-units-and-time.md#flips), which change the data.

## Inspecting the view

Where the camera is, what is under the pointer, and going to a point - the **Inspect** block of the Camera & scene panel, and two overlays at the top left of the view. The code is in [`pose.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/render/pose.ts), [`pick.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/render/pick.ts) and [`inspector.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/render/inspector.ts).

| Control | Default | Meaning |
|---|---|---|
| **Camera position over the view** | on | The camera readout, below. Also closed with its **×**. |
| **Click shows what is there** | on | Click-to-pick, below. |
| **Yaw convention** | Viewer | Which yaw the readout, the pose boxes and the jump box show and read. |

These three are remembered in the browser (`localStorage` key `heat3d.inspect`).

### Camera readout

At the top left of the view: the camera's **x**, **y**, **z**, **yaw** and **pitch**, live, with a tag naming the yaw convention. It shows the same numbers as the [Pose](#pose) boxes and costs nothing while flying (it is written to the page on the frame clock, without re-rendering the panels).

- **copy** (or `Shift+C` with the view focused) puts `x X y Y z Z yaw A pitch B (viewer yaw)` on the clipboard, with `.` decimals whatever the language - a line the jump box, and any script, reads back.
- **go to** (or `G`) opens a box under it: paste a point and press `Enter` to look at it, or paste a whole copied pose to stand in that view. `Esc` closes the box.

### Coordinates: the data's own frame

Every coordinate the inspection tools show or accept is in the **loaded data's own frame**: the [axis mapping](axes-units-and-time.md) of the load (up axis, flips, scale) is undone. A position read off the view is the number the source table holds, and a number from the table typed into the jump box lands on that spot. When the mapping changes nothing (a Y-up, unscaled load - which is what the capture tools and the level exporters write) this is simply the world; otherwise the readout carries a **data frame** tag. Without a dataset, coordinates are world coordinates. Yaw and pitch are always about the viewer's world, Y up.

### Yaw conventions

| Convention | Yaw 0° looks along | Grows towards | Used by |
|---|---|---|---|
| **Viewer** | -Z | -X | the fly camera, [preset views](#preset-views) |
| **Game / capture tools** | +X | -Z | the capture tools' `yaw` columns and poses; in a level exported in the viewer's frame, the game's own yaw |

Pitch is the same in both: up from the horizontal. The two differ by a quarter turn and nothing else:

> viewer yaw = game yaw - 90°

A direction `d` is `(cos p · cos y, sin p, -cos p · sin y)` in the game convention and `(-sin y · cos p, sin p, -cos y · cos p)` in the viewer's. Choose **Game / capture tools** to type a yaw straight out of a capture table, or to compare the readout with one.

### Going to a point

**Go to a point**, in the Inspect block (and the readout's **go to** box):

- the text box takes `x, y, z` or `x y z` (or `x; y; z`), with a decimal point or a decimal comma - `-321.6, 137.8, -59.9` and `-321,6 137,8 -59,9` are the same point. Five numbers add a yaw and pitch, and a pose copied from the readout or the pose boxes is read whole, labels and convention included;
- **yaw °** and **pitch °** (optional) turn the camera, in the chosen convention;
- **Look at** keeps the heading (tipped to look down at least 20° if it was looking level) and backs off along it to the current distance, held between 0.3% and 3% of the scene's width - 6 to 60 m on a two-kilometre level. The focus distance, the parallel view's height and the fly speed follow, so the view arrives usable;
- **Stand here** puts the camera on the point, turned to the yaw and pitch given, or as it was.

A pasted pose with its own yaw and pitch always stands in that view.

### Click-to-pick

A click on the view - press and release without dragging more than 4 pixels; a drag still looks around - shows a card at the top left with what is under the pointer. While the [ruler](measure.md) is on, clicks go to the ruler instead. The click that gives the view the focus, coming from a panel or another window, only does that: it opens no card, so clicking the view to use its keys does not also pick something.

**A drawn data point wins.** The nearest sample within 8 pixels of the click, of those actually drawn: the rows in the time window and the lifetime, passing the [filters](filters.md), the groups shown and the difference split, inside the distance cull and a slice that clips the heat. In the box replay, a box under the pointer (anywhere on it). The card lists every column the row carries, under the source's own column names - time (wall-clock, or the file's own seconds with `m:ss.ss`), person, group, session, each retained column, the position and the look direction - and the distance from the camera. Only columns the load kept are in memory: a column not chosen as a [filter column](column-mapping.md) is not shown.

**Otherwise the level's surface**: the point where the click's ray meets the level's real triangles (not the ruler's reference plane), with the **part** it belongs to (the exporter's name, `structure:props`, `ground:terrain …`), its **kind** (ground, structure, water, map image), the coordinates and the distance. Geometry hidden by a slice or the distance cull is passed through. Where the level has a [navigation mesh](model-levels.md#navigation-meshes), a line names it and says whether the spot lies on it (✓). A part name prefixed `≈` was guessed from the parts' bounding boxes, because that part of the level was simplified on loading.

The card stays until it is closed (**×**, `Esc`), another click answers something else, or a click on empty space. A cyan cross is drawn at the point in the scene and a ring over it on screen. Its buttons: **copy** (every value, and the coordinates as `x, y, z`), **Look at**, and **Stand here** (on a data point, looking the way the row looked when it has a look direction; on a surface, 1.7 m above it).

The level is indexed for picking on the first click that needs it: a grid of columns over its footprint, built a few milliseconds at a time between frames so the view never stops (about a second of work for a level of several million triangles), and kept until the level changes. Until then the card says *Preparing the level for picking* with a percentage, and answers the click when it is ready. A data-point search over more than four million drawn rows is spread over frames the same way.

## Depth of field

A collapsible section in Camera & scene, titled *Depth of field - on* while enabled. Off by default: it is a presentation effect, and the default view should show the data rather than an interpretation of it.

| Control | Default | Range (jog) | Meaning |
|---|---|---|---|
| **Enabled** | off | | |
| **Focus on what was framed** | on | | Focus at the distance the last framing used (*Focused at N m.*). |
| **Focus distance** | 1000 | 1-200,000, logarithmic (10,000,000) | Shown when the focus is manual. |
| **Aperture** | ±35% | ±0.2% to ±2000%, logarithmic (±200000%) | The depth kept sharp, as a fraction of the focus distance - relative rather than an f-number, because scenes range from a room to an eight-kilometre map. |
| **Maximum blur** | 12 px | 1-48 (256) | The largest blur radius; the cost scales with it. |

It blurs the **level, grid and boxes** - *not the heat*. Heat at a pixel is the sum of sprites at many depths, so it has no single depth to be out of focus at; blurring it by whatever geometry sits behind it would be wrong wherever it floats in front. Sharp data over softened context is also the more useful of the two. The blur is a 24-tap golden-angle gather in the composite pass, weighted so a sharp foreground is not smeared outward by the blurry background behind it. Changing it redraws without restarting the heat accumulation.

## Canvas resolution

The canvas is rendered at the display's pixel ratio, capped at 2. The heat buffer may be rendered at a lower resolution than that ([Heat resolution](performance-and-stats.md)).

## Pages in this section

- [Gamepad and HOTAS](gamepad.md)
- [Keyboard and mouse reference](keyboard-reference.md)
