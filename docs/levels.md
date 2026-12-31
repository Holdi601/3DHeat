---
title: Levels and background geometry
nav_order: 13
has_children: true
---

# Levels and background geometry

A level is the 3D place where the game happened - a map, a town, a track. Put one behind your data and you can see *where* the heat is. The **Map and background** panel (see [Glossary](glossary.md) for "level") gives you three kinds of context:

- a **map image**, georeferenced by two anchors - see [Map images](map-images.md);
- a **3D level** - `.glb`, `.gltf`, `.obj`, `.stl` or `.ply` - split into ground, structures and water and simplified on import - see [3D levels](model-levels.md) and [Level appearance](level-appearance.md).
- a **world backdrop** - for a recording that says where on the earth it is (a Tacview ACMI file), the real terrain, roads, water, airfields and buildings, downloaded from open data - see [World backdrop](world-backdrop.md).

With nothing loaded, the scene is dark with a grid and coloured axes (**Grid** and **Axes** in [Camera & scene](camera.md)), and the panel says *Nothing loaded - the scene shows a grid and axes. Add a map image or a level mesh to give the heat context.*

The level is shared by all three tabs: a course loaded in the Race analysis tab is the same level the heatmap shows.

![The Map and background panel with a level loaded: Map image and 3D model buttons, Theatre, Opacity, Brightness, Save to library and the Library list](assets/img/en/level-panel.webp)

## Put a level behind your data

1. Load your data first ([Getting data in](getting-data-in.md)), so the level is fitted to it.
2. Open **Map and background** in the sidebar.
3. Pick the **Game**, then the **Map**, and press **Show this map**. Only maps the map tools have made from your games are listed (the levels folder, see below), each by its name and, where the tool left one, with a picture of it. Data on a map that is there gets it by itself.
   Without a map tool's map, press **Map image…** for a picture or **3D model…** for a 3D level, and pick the file. For a real-world recording, use **World backdrop** or **Theatre** instead.
   A map you pick always replaces the one shown, and stays: the automatic level never puts the data's map back until you load other data, also after 3DHeat starts again with your last workspace. When the map shown is not the data's, a note under the level says so and offers **Keep the data on this map**, **Unload the data** and **Back to** the data's map. **Unload the level** (in **Data**) clears the map; a map picked after it loads as usual.
4. Wait for the progress line to finish. A big model is simplified first (see **Simplification target** below).
5. Press **F** in the view to frame everything. Use **Opacity** and **Brightness** until the heat stands out from the level.
6. Press **Save to library** if you will use the level again ([Level library](level-library.md)).

## Where the maps come from

The maps and unit models come from one folder, the **levels folder**, which the map tools ([Extractors](extractors.md)) write into. **Maps from:** above the map list (and under Settings) names it.

- **In the app**, the first start asks *Where are your maps?*: it lists the folders on this computer that hold maps or unit models (the one `HEAT3D_LEVELS` names, the one a browser version running here reads, the map tools' standard folder `%LOCALAPPDATA%\3DHeat\levels`, and folders named `3DHeat-Data\levels` or `3DHeat\levels` in your home folder or on a disk, at its top or one folder down), each with how many maps and unit model packs it has, the fullest picked. **Use this folder** keeps it; **Choose another folder…** picks one by hand. **Change** next to *Maps from* asks again later. The map tools then write into that folder too. With nothing open the window starts again on the new folder; with data open the maps follow at once and the unit models after **Restart now**.
- **In a browser** the folder is the one the local server reads: `HEAT3D_LEVELS`, else `levels` in `tools/local-data.json`, else the map tools' standard folder.

With no maps there, the panel says which folder it looked in and how to fix it (pick the folder that holds them, or make maps with the map tools).

## Unit models

**Unit models** says how the units of the loaded data are drawn, chosen for each game on its own. It is the first setting under **Figures** (team mode and the match replay) and also sits under the maps:

- **Game models (full detail)**, the default: the game's own model pack, made from your install by its tool. A vehicle the pack lacks borrows another game's model of the same vehicle, else gets a simple figure.
- **Simple figures**: no game's models at all.
- **<Other game> models**: that game's models wherever it has the same or a similar vehicle (matched by the real vehicle's name, an aircraft only for an aircraft), for example War Thunder's models on a DCS recording. The rest keep their usual look.

A line under the choice says what it does now: game models for so many of the units, game models on this PC but not in use, none found (the units are simple figures), or, in a session, that the host uses game models you do not have yet. While models are still on their way it says how many ("Still loading: 3."), and it names those that could not be loaded and stay simple figures. A model whose download failed on the way (no answer, a dropped line, a busy server) is asked for again after 2, 5, 10, 20, 40 seconds and then every minute, and counts as still loading meanwhile; at most four models download at once, and a download is given up only after 30 seconds without a byte. The match replay's unit list repeats that line in the classic layout; in the new one the Players page shows only a small turning ring while models are still on their way (its tooltip is the line). Packs are found in the levels folder (`<levels>/model-packs/<game>/`) without any setting; `HEAT3D_MODEL_PACK` or `modelPack` in `tools/local-data.json` name other places.

The choice is kept in this browser and applies at once. A choice for one game never changes another game's recordings. In a session, members draw what the host picked for its data's game (their own choice is back after the session), and a host whose own server has no packs (`3dheat serve`) draws the packs it shares from the shared copy, as the members do. The app's window reads the packs of its levels folder itself, with the same levels of detail and **Model detail** as the browser.

## What a level does for the heat

- It **occludes**: datapoints behind it are dimmed per surface, and datapoints behind the terrain are hidden ([Depth and culling](depth-and-culling.md)). With no level, there is no occlusion.
- It is **cut** by the [Slice](slice.md) and, with *Cut the level too*, by [distance culling](depth-and-culling.md#distance-culling), together with the heat.
- It is the only thing [depth of field](camera.md#depth-of-field) blurs, besides the grid and the boxes.
- A 3D level **widens the camera's far plane** when it is larger than the data: near and far are calibrated from the dataset, and an exported map several kilometres across would otherwise sit entirely behind the far plane and leave an empty view. The far plane becomes 3 × the level's horizontal extent when that is larger, and the fly speed is raised to at least extent / 12. The near plane stays where it is: the reverse-Z depth buffer needs no ratio between the two (on the classic fallback the near plane actually used is kept at far / 100,000 or more, [Camera](camera.md#near-and-far)). It is only ever widened, never narrowed.

## The panel, top to bottom

| Part | Details |
|---|---|
| **Map image…**, **3D model…** | Load one; it replaces the current level. |
| **World backdrop**, **Forget map tiles** | Only for a dataset with a geographic reference: build the real place under it as the level, or delete the downloaded tiles. [World backdrop](world-backdrop.md) |
| **Simplification target** | The triangle budget for the next model import: *Full - no simplification* (default), *High - 8M*, *Medium - 3M*, *Low - 800k*, *Silhouette - 100k*. [3D levels](model-levels.md#simplification) |
| Progress and **Cancel** | While decoding or importing. |
| Import note | Triangles before and after, the ground / structures / water split, the level of detail used. |
| Name and size | `width×height px · x × z m/px` for an image, `N triangles (from M)` for a model. |
| **Opacity**, **Brightness** | Both kinds. |
| Image controls | **Desaturate**, **Flip north/south**, **Placement** (two anchors), **Fit to data bounds**, **Elevation**. [Map images](map-images.md) |
| Model controls | Ground relief, water, ground triangles, wireframe, texture, captured colour, structures, part classification. [Level appearance](level-appearance.md) |
| **Save to library**, **Remove** | [Level library](level-library.md); Remove unloads the level. |
| **Library** | Levels stored in this browser. [Level library](level-library.md) |

## Pages in this section

- [Map images](map-images.md)
- [3D levels](model-levels.md) - formats, parts, classification, simplification, textures
- [Level appearance](level-appearance.md) - every control for a 3D level
- [Level library](level-library.md)
- [World backdrop](world-backdrop.md) - the real world under a recording, from open data

How to get levels out of games and engines is the business of the separate exporter tools (see the repository [README](https://github.com/Holdi601/3DHeat/blob/main/README.md)); the contract they write to is summarised in [3D levels](model-levels.md#the-exporter-contract).
