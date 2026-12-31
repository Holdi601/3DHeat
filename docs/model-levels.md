---
title: 3D levels
parent: Levels and background geometry
nav_order: 2
---

# 3D levels

A 3D level is a model of the place - hills, streets, buildings - that your data sits inside. It lets you see which floor, hill or rooftop the heat is on. The viewer splits it into ground (solid), structures (see-through, so you can look inside) and water.

## Load a 3D level

1. Load your data first ([Getting data in](getting-data-in.md)). The model must use the same world space and unit as the data, Y up.
2. In **Map and background**, choose a **Simplification target**. Leave it at *Full - no simplification* unless the model is huge.
3. Press **3D model…** and pick a `.glb`, `.gltf`, `.obj`, `.stl` or `.ply` file.
4. Wait for the progress line. **Cancel** stops it.
5. Press **F** in the view. Ground is solid, structures are see-through shells, water is flat.
6. Tune the look in [Level appearance](level-appearance.md). Press **Save to library** to keep the result ([Level library](level-library.md)).

![A 3D level loaded: opaque ground with contour lines, see-through buildings, flat water](assets/img/en/model-levels-loaded.webp)

**3D model…** loads the level mesh. It is parsed, classified and simplified in a background worker ([`modelWorker.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/modelWorker.ts)) with a progress line and **Cancel**: *Reading model*, *Parsing file*, *Packing N textures*, *Classifying N parts*, *Simplifying ground (N tris)*, *Simplifying structures (N tris)*, *Building wireframe*.

## Formats

| Format | What is read | Limits |
|---|---|---|
| `.glb` | Every mesh primitive with `mode` 4 (triangles) or no mode, with each node's world transform applied; `POSITION`; `COLOR_0` (vec3 or vec4) as vertex colour, or the material's `baseColorFactor` where a primitive has no `COLOR_0`; the material's `baseColorTexture` and its `TEXCOORD_n` as a texture (drawn as it is: a textured part's vertex colour is only its fallback under Colours, never multiplied in, unless the material has `extras.tintByVertexColor: true`, when its `COLOR_0` multiplies the texture: one image drawn in many tints, as Source 2 maps paint their objects); its `normalTexture`, `metallicRoughnessTexture` (with `roughnessFactor`, `metallicFactor`) and `occlusionTexture` on the same coordinates (see [Surface maps](#surface-maps)); the level's climate from `asset.extras.env` or the scene's `extras.env`; node and mesh names as part names. | Lines and points are skipped. |
| `.gltf` | The same. | Only with embedded buffers: a glTF that references an external `.bin` is refused with *Export as a single .glb so the geometry is embedded.* |
| `.obj` | Faces, with `o` and `g` blocks as parts. | Geometry only (no materials). |
| `.stl` | Binary and ASCII (`solid …`). | One part. |
| `.ply` | ASCII only. | Binary PLY is refused with *Convert to .glb or binary .stl.* |

Geometry only: positions, normals and triangles welded into one buffer, plus colours and texture coordinates where present ([`modelParse.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/modelParse.ts)). A model with no triangles is refused. The model must be in the same world space and unit as the data (Y up): nothing is transformed to fit.

## Ground, structures and water

A level is split into three classes on import, because they want opposite treatments ([`classify.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/classify.ts)):

- **Ground** - drawn opaque and shaded with relief cues (slope, contours, an elevation ramp) so position can be read against it.
- **Structures** - buildings and props stand between the camera and the heat inside them, so they are drawn as a **transparent shell** (faint faces with a bright rim, plus deduplicated edges) - or, when textured, solid in their textures.
- **Glass** - a structure part whose material is marked glass (`extras.kind` `glass`, or `alphaMode` `BLEND` with a see-through `baseColorFactor`) stays see-through when the structures are drawn solid: a windscreen or a stand's window shows what is behind it. It is drawn after everything solid, blended at 40 % of the face opacity, without hiding what lies further back (one pass, not sorted: panes behind panes mix in any order). Other `BLEND` images (foliage, fences) are cut at half alpha like `MASK`; `BLEND` JPEGs, which have no alpha, stay solid. WebGPU, WebGL2 and the app's viewport draw it the same way.
- **Water** - flat, without terrain cues: a contour line across a lake is nonsense.

Each part (glTF node, OBJ object or group) is classified on its own, by the first rule that applies:

1. **The exporter's label.** A name starting with `ground:`, `structure:` or `water:` (or with `|` instead of `:`) is taken at its word. The project's own exporters label every part this way.
2. **Water names.** `water` as a word (not *water tower*, *-tank*, *-mill*, *-front*, *-fall*, *-pump*, *-pipe*), `ocean`, `sea`, `lake`, `pond`, `lagoon`, `river`.
3. **Ground names.** `terrain`, `landscape`, `ground…`, `…_ground`, `heightmap`, `floor…`, `map` / `map_…`, `base` / `base_…`, `road`, `street`, `pavement`, `sidewalk`.
4. **Structure names.** `house`, `building`, `bldg`, `wall`, `roof`, `door`, `window`, `stair`, `prop`, `asset`, `clutter`, `debris`, `crate`, `barrel`, `fence`, `tree`, `rock`, `bush`, `vehicle`, `car`, `truck`, `tank`, `bridge`, `tower`, `silo`, `hangar`, `bunker`.
5. **Geometry.** A part covering more than 25% of the map's X-Z area with more than 60% of its triangle area facing up is ground. A part with less than 45% facing up, or taller than 15% of the level's height while covering less than 10% of its area, is a structure. The up-facing share is weighted by area, so a house is not called flat for having a roof.
6. **Otherwise ground** - an ambiguous part defaults to ground, because a near-invisible shell default would make the level look like a rendering failure.

A model that is a single part classified as a structure is made ground instead (*single unnamed mesh - treated as ground*).

### Faces drawn once, fallback ground

Two surfaces at exactly one depth fight for every pixel: which wins changes from frame to frame, and the ground flickers and looks shattered. On import the viewer keeps such a face once:

- **Repeats.** A triangle on the same three corners, wound the same way, as one before it (in any part) is left out: a level that places two models on one spot (a door's whole and broken model, a floor twice) draws it once. Faces back to back (a double-sided face, wound both ways) are not repeats. A Rainbow Six Siege map loses about one triangle in twelve this way.
- **Fallback ground.** A node with `extras.fallbackGround: true` (and Rainbow Six Siege's ground plates, `extras.r6.plate`) is ground only where nothing else is: it is cut along a 2 m grid seen from above, and only the pieces over a square that no other `ground:` triangle reaches are kept. Drawn whole, those wide sheets lay inside the real floors, capped stairwells and ran over sunken rooms.
- **Helpers.** A mesh whose node or mesh name says `collision`, `audioblocker` or `occluder` is a physics, sound or visibility helper the game never draws: it is left out, so no grey slab stands in a room or over a doorway.

`tools/probe-level-flicker.mjs` checks a level for flicker: a still camera, the structures see-through and solid, no pixel may change between frames.

### Navigation meshes

A part named `nav:…` (a level exporter's `nav:walkable`) is a navigation mesh: where a soldier can stand. It is listed as ground (*navigation mesh - not drawn, as it lies on the ground; clicks still find it*) but **not drawn**. It is draped over the ground it was generated from, coplanar with it to within centimetres, and drawn as ground the two surfaces fought for every pixel: on a level with a baked ground texture the whole playable area showed as hard-edged patches of grey and beige, one per nav triangle. It is kept, unsimplified, so that [click-to-pick](camera.md#click-to-pick) can say whether a spot is walkable. Library entries do not keep it.

### Plants and placed models

A level can carry its trees and bushes as **plants**: hundreds of thousands of them (a World of Warships island map has some 400,000). It can carry the models a map places many times the same way: island tiles, rocks, buildings, wharves, wrecks. They are not part of the level's triangles. Each kind has a few shapes, finest first, and each placement has its own position, turn and size. The viewer draws them with WebGPU, WebGL2 and in the desktop app's viewport, a patch of the map at a time:
- patches out of view are skipped;
- a patch whose biggest member (its height or its width, whichever is more: a house is wider than tall) would be under 2 pixels is skipped too, and the ground's own colour shows the forest there;
- a kind with the game's own switch distances (`lodDistances`) takes the shape the game would draw at that distance, measured on a 1080-pixel-high, 60-degree view (a smaller window or a wider view switches sooner);
- a kind without them uses its coarser shape when its members are under 28 pixels, the full shape otherwise.
- a kind whose last shape is the extractor's own stand-in, not one of the game's (`extras.levels` names it `glyph`, `impostor` or `standin`: War Thunder's trees end in an 18-triangle diamond where the game draws a picture of the tree), takes that stand-in past the game's last distance only once its members are under 28 pixels, its last real shape till then (except in **Simplified**). Before, War Thunder trees 60-130 m from the camera were dark diamonds.

A patch switches back to a finer shape only once it is 8% nearer than where it switched to the coarser one, so nothing flickers at the switch distance. A patch of many triangles that reaches across a switch distance, or out of the view, is gone through thing by thing, each with its own distance: on a 400 km map a patch is kilometres wide, and drawn whole in the shape its nearest forest block asks for it was tens of millions of triangles, switched in one frame.

Woods placed in blocks (one shape with many trees standing apart, the IL-2 maps' 100 m tiles) go on past their last shape: the viewer makes a shape that keeps one tree in two, so much wider that the wood hides as much ground as before, draws it from where such a tree is 3 pixels wide, and does the same again further out (`src/render/plantThin.ts`). The file needs nothing for it. Houses and shapes in one piece are never thinned.

**Level detail** in the level panel (shown when the level has plants or placed models, or a [surface maps file](#surface-maps) beside it) sets how fine they are drawn: **Auto** (the default) draws each kind by the game's own distances and coarser while frames run late (down to a quarter of them; one hitch does not count, and it comes back once the frames' measured work leaves room, also on a 60 Hz display), **Full detail** always as the game draws it: the game's own distances, never shrunk, and the finest shape of a kind the game gives no distances or whose coarser shapes the extractor made (drawing the finest shape everywhere drew a War Thunder town's 35M triangles in view through every structure pass, p99 30 ms; as the game: 7.7M, p99 10-16 ms), **Simplified** always its coarsest.

Plants are solid, lit like the ground, and cut by the slice and the distance cut. They are drawn in their own colours when the level shows any colour (its texture, its captured colour, or structures in their own paint), and grey on a grey level; from their images with the **Ground texture** switch, leaf cards cut out where the image is see-through. The level panel's **Trees and placed models (count, kinds)** switch turns them off. The library keeps them with the level (entries saved before did not), and a level turned, set to its true size or moved under other data takes them along.

A kind the exporter marks as a building (`drawAs: "structure"`: houses, walls, furniture) is drawn like the level's structures instead, the same in all three renderers: see-through shells or solid with the structures' switches, from its images with **Structure texture**, its glass see-through, cut by the slice, and the heat behind it shows as behind any wall. The structures' line in the level panel counts them (*N placed buildings and objects*). A level's first look counts them as its own buildings (very many of them untextured start grey without edges, not as tinted shells), a level of placed kinds alone loads, and the finer images of a surface maps file reach them. **Wireframe edges** outlines them too, with the shape drawn at their distance: the lines are built when first shown (in the background on a big level), as strong as the level's own, panes and trees without.

Every primitive of a shape is drawn (a house's walls, roof and windows; a tree's trunk and leaves), each in its own colour or image. The images of all kinds go into the level's one texture atlas.

**Show part classification (N)** in the panel (shown for models with more than one part) lists every part with its class and the reason - *labelled by the exporter*, *name matches pattern*, *covers X% of the map, Y% up-facing*, *Y% up-facing, Z% of level height*, *ambiguous - defaulted to ground*. To change one, rename the part in the source model and import again; the split is baked into the index buffers.

## Simplification

**Simplification target** sets the triangle budget for the next import ([`simplify.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/simplify.ts)):

| Setting | Triangles |
|---|---|
| *Full - no simplification* (default) | all |
| *High - 8M triangles* | 8,000,000 |
| *Medium - 3M triangles* | 3,000,000 |
| *Low - 800k triangles* | 800,000 |
| *Silhouette - 100k triangles* | 100,000 |

The budget is split **60% to structures and 40% to the ground**, simplified separately - structures lose their shape fastest under decimation. Water is not simplified. Simplification is edge collapse with quadric error metrics ([meshoptimizer](https://github.com/zeux/meshoptimizer), via WebAssembly), after welding coincident vertices, so silhouettes and hard edges survive. The import note reports `source → now triangles, deviation X%`, the ground / structures / water split across the parts, and - when *Full* was used on a model above 8M triangles - suggests *High* (up to 30M) or *Medium* (above). Without WebAssembly the simplifier is unavailable and the import says so.

Levels from the project's own exporters are budgeted already; the target exists for raw art with no budget behind it.

## Textures

A `.glb` whose parts carry base-colour textures is drawn in them - a racing-course export, for example, carries one per terrain tile and one per placed model.

Ground texture is shown by default when present; structures that carry textures start **solid, in their own textures** (kerbs, guardrails, tyre walls and signs are the edges of a road, not buildings to look inside), with the wireframe off and flat shading off. See [Level appearance](level-appearance.md).

Textured structures keep the full mesh light (their textures have none baked in; the ground's, which has, gets it softened), applied in linear light: the light is raised to 1/2.2 before it multiplies the sRGB texel ([`levelLight.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/render/levelLight.ts)). Multiplied as it was, a dark game rock or a wall in shade came out nearly black beside the ground.

**Painted ground** blends its layers per pixel, as the game does. A ground part whose primitive carries `_LAYER_WEIGHTS` (VEC4, unsigned byte, normalized: each corner's share of up to four layers, adding up to 255, byte *k* for slot *k*) and whose material lists its layers in `extras.layers` (`[{slot, uv:[a,b,c,d,e,f], color, texture}]`: the layer's base-colour texture, and the map from the part's `TEXCOORD_0` to the layer's own UV, u' = a·u + b·v + e, v' = c·u + d·v + f) is drawn as the mix of those layers, by the corner weights, in WebGPU, WebGL2 and the desktop app's viewport; their surface maps mix the same way. The material's own texture is what a viewer without blending draws (the Dota extractor 0.14.0 writes the layer that wins at the corners there). Each layer's image becomes a repeating tile of the atlas, and the material a *blend set* after the tiles ([`atlas.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/atlas.ts) `blendTable`); a blended vertex's tile number points at its set, and its weights cost 4 bytes a vertex more. A level without weights has no such buffer and draws as before.

## Large levels

- Above **300,000** structure triangles the structure edges start switched off and the face opacity at 35%: with an edge in every pixel the district reads as flat white.
- The camera's far plane widens to fit the level ([Levels](levels.md#what-a-level-does-for-the-heat)).

### Tiled terrains (big maps)

A whole island of 30 km at 7.5 m a sample is too big to load as one mesh. An extractor can also write such a map **tiled**: `<Level>.terrain.json` and `<Level>.terrain.bin` beside the level's `.glb` in the levels folder. When both are there the viewer loads the tiled one, and the level shows in about a second:

- the ground is drawn from its height samples near the camera in full detail and coarser further off, the finer pieces loaded as you look round; changes of detail blend in rather than pop;
- buildings and other placed objects show within a few kilometres of the camera (further when it is high), as boxes at first;
- when the level's `.glb` carries its placed objects as their own models (`asset.extras.objects` is `"meshes"`: a mesh per model, a `structure:*` node per placement; the Arma 3 extractor 0.9.0 and later), the viewer reads only those nodes from it in the background (its ground, water and roads come from the tiles) and then draws every object in its own shape and textures over the tiled ground instead of the boxes. They come in order of place, so WebGPU and WebGL2 cut them into patches of the map and draw only the patches in view within 2.5 km of the camera (up to 6 km when it is high); the desktop app's viewport draws them all;
- the GPU keeps a fixed amount for the ground (about 13 MB), whatever the map's size;
- the ground's colours (beach, rock, roads ...) are its ground texture: **Ground texture** in the panel turns them off;
- a tiled level stays in the levels folder: **Save to library** keeps no copy of it.

The ground check, the heightless-recording fit and a click on the ground read the heights straight from the tiles. The format is described in [`terrainFormat.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/world/terrainFormat.ts); the Arma 3 extractor (version 0.6.0 and later) writes it.

## For developers

### Texture atlas

Every texture is packed into **one atlas** in the import worker ([`atlas.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/atlas.ts)), so the level stays one draw, one sampler and one texture-coordinate attribute on both backends:

- packed in shelves at each image's own size, shrunk only if the set would not fit **8192 px** either way (WebGPU's default texture size limit);
- a **16-pixel gutter** around every image, and only the 5 mip levels that gutter protects, so a distant sign never samples its neighbour's texture;
- **repeating textures** stay repeating. An image whose glTF sampler repeats (the glTF default) and whose texture coordinates leave 0..1 - a brick wall whose UV runs 0 to 40 along it - becomes a *tile*: its vertices keep their own coordinates and a 16-bit tile number, and the shaders wrap the coordinate into the tile's rectangle per pixel, taking the mip level from the unwrapped coordinate so the seams do not show. A tile's gutter holds its own opposite edge. An axis whose sampler clamps is clamped; an image whose coordinates stay inside 0..1 is drawn as before. A level with tiles costs 4 bytes a vertex more;
- kept **as pixels, not encoded**: the worker reads the drawn atlas back once and makes its mip levels itself, and the renderer writes them to the GPU a slice a frame. Encoding it (WebP) took 18 of the 24 s an 8k-atlas level took to load, and decoding and scaling it again held the main thread for 300 ms. Only the [level library](level-library.md) encodes its copy (JPEG, or WebP with cut-outs), in its own worker. A device whose texture limit is below the atlas takes the first mip level that fits.

### Big levels

A level arrives without holding a frame, however big ([`webgpu/renderer.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/render/webgpu/renderer.ts) `flushUploads`, [`webgl2/renderer.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/render/webgl2/renderer.ts) `flushGeometry`):

- its buffers and its atlas are written a slice a frame, and the level is drawn once all of it is there (a big level in slabs: each slab once its own buffers are there, see below). WebGPU writes 1 MB at a time for at most 3 ms a frame, starting at 8 MB a frame: the amount grows (up to 48 MB) while writes go quickly and halves when one has to wait for the browser's GPU process. WebGL2 writes 1 MB at a time for at most 4 ms a frame;
- a level whose vertices or biggest index set would need a buffer over **128 MB** is cut into slabs of vertices ([`levelSlabs.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/render/levelSlabs.ts)): slab k holds a run of the file's vertices (views, not copies) and every triangle, edge and water triangle whose corners all lie in it, renumbered from the slab's first vertex; the few that reach across slabs go into one small extra mesh with copies of their corners. Each slab is its own mesh with its own buffers and draw, in WebGPU, WebGL2 and the native viewport. The cut runs a million indices a step, a few steps a frame; a new simplification (level of detail) is cut the same way. The browser's GPU process spent 70-120 ms making or first filling a buffer of close to a gigabyte, but stays near 20 ms with buffers of about 128 MB made one or two a frame;
- WebGPU makes a level's buffers over several frames, about 128 MB a frame (at least one buffer); WebGL2 gives at most one buffer over 16 MB its storage a frame;
- the slabs are shown one a frame as their buffers come up, each drawn once into a single pixel before it is shown, so the card's work grows a slab at a time: the whole level's first draw at once cost it 100-330 ms on a 1.4 GB theatre. In WebGPU and WebGL2 that single-pixel draw runs at most about 3 million indices a frame (whole triangles), so a big slab takes a few frames to come up instead of one long one;
- the native viewport cuts the level into the same slabs on its own thread, and makes, copies and waits for one slab at a time, so the render thread's frames reach the card between them. Its buffers and textures are filled through one 16 MB mapped staging buffer that the thread copies from and submits itself, so no copy is left queued for the render thread's next submit (its atlas and its surface atlas are made there too: a surface atlas made on the render thread held a present 58 ms); the thread and its helper threads run at below-normal priority, so making a slab never takes a core the render thread is waiting for (`HEAT3D_LEVEL_POOL=normal` turns that off). That thread waits by polling, not with a blocking wait: a blocking wait held the graphics library's lock the frame's present needs, and frames stalled 16-67 ms behind each copy. Its slabs too are shown one a frame, each drawn once into a single pixel the frame before; its mesh shaders take a level without colours or texture coordinates too (a small uniform says which it has);
- the texture atlas is drawn in the import worker's memory, not on the GPU: a GPU canvas held the browser's GPU process while it loaded its shaders, read the atlas back (130 ms for 8k) and went away, and the page's frames waited;
- a level's tile numbers (16-bit in the file, 32-bit or float on the GPU) are widened a slice at a time as they are written, not all at once;
- a big level's structure edges (the wireframe of its buildings, off by default above 300,000 structure triangles) are sent to the GPU only when the wire is first shown: on a 47M-triangle theatre they were 500 MB, a sixth of its uploads;
- a level without vertex colours, texture coordinates or repeating textures has no buffers for them: WebGPU and the native viewport bind a buffer of a few bytes in their place and the shader reads white, -1 and 0 (a small uniform in the atlas group says which the mesh has), WebGL2 leaves the attributes off and sets their constant values. On a 37M-vertex theatre the white, the -1 and the zero tile numbers were 890 MB of GPU memory and 740 MB of uploads;
- the ground's wireframe edges are built in a worker when the wire is first shown (3.4 s on that theatre), and the edges are built by a counting sort by vertex, about 4x faster than sorting;
- the native viewport (desktop app) gets the atlas's mip levels as parts of one message, not copied into one buffer first (a 370 ms frame on an 8k atlas) - an atlas kept in its raw form is handed over as pieces of the file and read 4 MB at a time while it is copied, so the page never holds a second copy of it - and 16-bit tile numbers as they are (it widens them itself); the page copies a level into the app's shared memory for at most 6 ms a task (a fixed 16 MB a task took 30-47 ms);
- the file is read in whole parts: tightly packed attributes copied as they are, vertices, colours, normals and indices appended a part at a time, normals and part measures without an array per triangle (reading a 1.4 GB theatre went from 8 to 3 s).
- only images a part draws as its base colour go into the atlas: a material's normal and metal/roughness images no longer take cells there.

### Surface maps

Where a textured part's material has a normal map, a metal/roughness map, an occlusion map or its own roughness or metal, the worker also makes a **surface atlas** ([`atlas.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/atlas.ts) `composeSurface`): half the colour atlas's size, the same cells in the same places (so one texture coordinate and one tile rectangle address both), each texel holding the normal's x and y (bent by the material's `scale`), the roughness and the metal. The occlusion map is multiplied into the colour atlas instead. A level whose images have none of these has no surface atlas and draws exactly as before; images without maps in a level that has some read flat, rough and not metal and get no highlight.

WebGPU, WebGL2 and the desktop app's viewport draw it with the textured ground and structures: the normal bends the level's own light (the tangent frame is built per pixel, the file needs no tangents), a smooth or metal surface gets a highlight from the level's key light, and metal takes its colour into the highlight. It is read only where a pixel covers fewer than about 8 of its texels (faded in from 4), so the far ground costs nothing more. It is written to the GPU a slice a frame like the atlas and counted in the level's memory. The [level library](level-library.md) keeps it as pixels (its metal is in the alpha channel, which an encoded image would not keep).

**A level's surface maps file.** An extractor may write a level's surface maps beside it instead of into it: `<Level>.surfaces.glb` next to `<Level>.glb`, for any game (the Rainbow Six Siege extractor does from 0.20.0). It is a glTF with one material per level material, of the same name, holding its `normalTexture`, `metallicRoughnessTexture` (with `metallicFactor`, `roughnessFactor`) and, for large surfaces, a finer `baseColorTexture` that replaces the level's own colour of that material; no meshes. The level is then as light as before under **Level detail: Auto** and **Simplified**; at **Full detail** (the setting is shown for such a level) the worker reads the level again with the file beside it and joins them by material name, while the level before stays drawn; its new atlas and surface atlas are then written to the card beside the ones drawn, a slice a frame, and put on the level's meshes together with the tiles' new places (the shape and texture coordinates are the same, so nothing else is uploaded again), in WebGPU, WebGL2 and the desktop app's viewport (`LEVEL_TILES` before the atlas). A level read again whose shape or coordinates differ is replaced whole. Leaving Full reads the level alone again the same way. It is not read when surface maps are off (a machine that says it has under 4 GB of memory). The levels folder, the library, the session's shared files and the server's level list never show it as a level of its own: it goes with its level (a session shares it as one of the level's side files). Only levels from the levels folder get it; a level file picked by hand is read alone.

Measured on this machine (RTX-class GPU, headless Edge with a returning user's profile, no game running, 2026-12-07), file to drawn in 8-10 s: a 1.4 GB DCS theatre (47M triangles) with WebGPU no frame over 50 ms (longest 35-42 ms; before the slabs four, longest 111 ms) and WebGL2 one (longest 69 ms; before three, longest 410 ms); a 1.0 GB Battlefield 6 map (29M triangles, 1,395 images) WebGPU one frame over 50 ms (longest 63 ms; before two, 139 ms), WebGL2 two (longest 167 ms; before four, 229 ms). In the desktop app (two runs each) the longest page frame on loading is 62-83 ms and the longest present 68-90 ms, against 90-111 and 162-201 ms before. Since 2026-12-12 (2D canvases that are read back draw on the CPU; the app's level thread no longer blocks its frames): in the app the longest page frame on loading is 50 ms on both levels and the longest present 61 ms on the theatre (was 86-131) and 116 ms on the map (was 116-148); in WebGL2 the four seconds after the textured map arrives have no frame over 34 ms. Since the level thread's staging buffer and lower priority (2026-12-12), the app's native draws stay under 4 ms while a level loads (were up to 60 ms), presents p99 39 -> 29 ms and longest 118 -> 83 ms on the map; a level made beside the render thread in the viewport's timing test holds no frame over 19 ms (was 54-60). Still over 50 ms: in WebGL2 the frame the model's result arrives in (67-216 ms: its message and a garbage collection), and in the app the gamepad poll (`navigator.getGamepads`, asked only while a pad has been seen) sometimes waits on the browser for 70-110 ms while a level loads. A 225 MB textured CS2 map (4.5M triangles, 247 images) takes about 4-6 s with no frame over 50 ms.

### The exporter contract

What the viewer needs from a level, whatever made it:

- one self-contained `.glb`;
- float32 `POSITION`, triangle primitives;
- node names `ground:*`, `structure:*` and `water:*` (anything else is classified by the rules above), and `nav:*` for a navigation mesh, which is kept but not drawn;
- world-space coordinates, **Y up**, in the same unit as the telemetry, so the data sits on the level without any placement step.
- plants and placed models (optional): one node per kind, named `plants:<map> <kind>` or `props:<map> <model>`, with identity transform and standard [`EXT_mesh_gpu_instancing`](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Vendor/EXT_mesh_gpu_instancing) (listed in `extensionsUsed`, not required). Its fields:
  - `TRANSLATION`: float VEC3, the foot.
  - `ROTATION`: VEC4, normalised short or float, any rotation.
  - `SCALE`: float VEC3, one size per axis.
  - `_ROW0`, `_ROW1`, `_ROW2` (optional): float VEC4 each, the three rows of each placement's exact 3 x 4 matrix (rotation and size, then the position in the fourth column). Where present they are used instead of the three above: they can also say a stretch along the world's axes after a turn.
  - The node's mesh is the finest shape: triangle primitives with `POSITION` (y up, the foot at the origin, size at scale 1), and optionally `NORMAL`, `COLOR_0` (else the material's base colour) and `TEXCOORD_0` with a base-colour texture (`alphaMode` `MASK` cuts it out; `BLEND` below full opacity, or material `extras.kind: "glass"`, is glass).
  - `extras: { kind, lods: [<mesh indices of the coarser shapes, finest first>], lodDistances?: [<distance up to which each shape but the last is drawn>], levels?: [<a name per shape, finest first>], height, drawAs?: "structure" }`; `drawAs: "structure"` draws the kind as a structure (see "Plants and placed models"); a last name `glyph`, `impostor` or `standin` marks the last shape as the extractor's stand-in, drawn only small on screen. `lodSource: "simplified"` says the coarser shapes are the extractor's simplifications of the finest, not the game's own: **Full detail** then draws the finest shape everywhere, Auto and Simplified use the distances. Extractors that write a level as one baked mesh give it detail steps this way (3DHeat-GameFiles `lod-steps`): its structures cut into cells of the map, each cell one placed kind with one placement, its finest shape the cell's triangles exactly as baked, then two or three simplified shapes. Open roofs and the walls button count such cells as the level's buildings; a click, a layout's objectives and their labels meet every placed structure in its finest shape, as they meet baked ones (before, objectives lay on the ground under such buildings and a click went through them).
  - what a replay can break (optional): `extras.breakables: [<ids>]` and a scalar attribute `_BREAKABLE` counting into it from 1 (0: none), either one a placement (beside `TRANSLATION`) or, for a kind placed once such as a baked level's cell, one a vertex of its shapes, the coarser ones too. A node placed once may instead end its name in ` breakable <id>`, as a baked part does. A replay's struck parts are then taken out of the placed structures and drawn on their own with their holes, as baked ones are.
  - `node tools/make-town-level.mjs --out=town.glb` writes a made-up level with every one of these (textured houses with glass drawn as structures, fences by exact rows, trees with leaf cards).

  Other glTF viewers draw the same trees through the standard extension.
