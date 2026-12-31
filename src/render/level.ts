import type { Bounds, GeoPlacement } from '../state/types';
import type { WorldLabel } from '../world/backdrop';
import type { DcsGroundData } from '../world/dcsGround';
import type { TerrainStream } from '../world/terrainStream';
import type { Breakables } from '../data/breakables';
import type { MirroredGame } from '../data/frames';
import { partOfCorners, placedCorner, placedOnce } from './plantHides';
import { PLANT_FLOATS, plantStructures, plantsTextured, type LevelPlants } from './plants';
import { unmarked } from './levelTint';
import type { LevelIndexHolder } from './levelIndex';

/**
 * Background geometry: the map under the heat.
 *
 * The reference look is a desaturated map with saturated heat on top, and that
 * separation is deliberate — the background has to carry enough detail to locate
 * a hotspot without competing with it for attention. Hence the brightness and
 * saturation controls default low rather than to the source image's own levels.
 */

export type LevelKind = 'none' | 'image' | 'model';

/** A source whose credit a level must carry on screen: see `ModelLevel.credits`. */
export type LevelCredit = 'openfreemap' | 'terrarium' | 'ourairports' | 'mapterhorn' | 'eox' | 'usgs' | 'ign';

/**
 * Ties one image pixel to one world position.
 *
 * Two anchors are enough for the axis-aligned scale-and-offset that game map
 * exports actually need, and they are what a person can realistically read off a
 * map: pick two landmarks, note their in-game coordinates.
 */
export interface MapAnchor {
  /** Pixel coordinates, origin top-left. */
  px: number;
  py: number;
  /** World coordinates on the ground plane. */
  worldX: number;
  worldZ: number;
}

export interface ImageLevel {
  kind: 'image';
  name: string;
  /** Decoded bitmap, ready for upload. */
  bitmap: ImageBitmap;
  width: number;
  height: number;
  anchors: [MapAnchor, MapAnchor];
  /** Height of the map plane in world Y. */
  elevation: number;
  opacity: number;
  /** 0 = original colour, 1 = fully grey. */
  desaturate: number;
  brightness: number;
  flipZ: boolean;
}

/**
 * A level mesh, split into the ground and the things standing on it.
 *
 * The split exists because they want opposite treatments: the ground is a solid
 * surface you read position against, while buildings are mostly in the way of
 * seeing the heat inside them — so structures render as a near-transparent
 * wireframe. One vertex buffer serves both; only the index buffers differ.
 */
export interface ModelLevel {
  /** Shared by a session's host (the shared item's hash): held only while the host shares it (`session/sessionFiles.ts`). */
  fromHost?: string;
  kind: 'model';
  name: string;
  /** The surface index the model worker made for it, filled when it arrives (`levelIndex.ts`); absent: built on the page. */
  lineIndex?: LevelIndexHolder | null;
  /** The level's climate where its file says it (`asset.extras.env`: `winter`, `desert`, ...): picks the models' looks (`figures/looks.ts`). */
  env?: string;
  /** The game, where it is one whose files were in mirror image (`data/frames.ts`). */
  game?: MirroredGame;
  /** What its file says of which way round it lies, beyond a game: `right` (the frame mark), or `scan` (a scan, which may be in a game's own world: `state/levelFit.ts`). */
  says?: 'right' | 'scan';
  /** Interleaved position+normal, ready for a VBO. Shared by every draw below. */
  vertices: Float32Array;
  /**
   * Per-vertex colour from the source file, 3 floats per vertex, or absent.
   *
   * Only a reconstruction export carries this; an engine export has no colour
   * to give. Its own array rather than a fourth field in the interleaved buffer
   * because most levels have none, and widening the stride for all of them
   * would cost a third more memory on the largest thing the viewer loads.
   */
  colours?: Float32Array | null;
  /**
   * Draw the level in its captured colour instead of grey.
   *
   * Off by default, and that default is the point. The viewer's whole look
   * rests on a grey map under saturated heat, so colour in the level competes
   * with the data for attention — see the note on `MESH_FS`. But a scanned
   * racetrack is one flat ribbon flowing into its surroundings, and shading
   * alone does not separate road from verge at any angle. So this is a switch,
   * not a new default: turn it on to find the road, turn it off to read the
   * heat.
   */
  showColours?: boolean;
  /**
   * Per-vertex UV into `atlas`, 2 floats per vertex; -1 marks a vertex with no
   * texture. Absent on untextured levels and on library entries saved before
   * textures existed.
   */
  uvs?: Float32Array | null;
  /**
   * Per-vertex tile number, absent or null when no texture repeats.
   *
   * 0 is a vertex whose UV above is an atlas UV. Any other number is a vertex
   * whose image repeats across its face - a brick wall, a fence - and whose UV
   * is the image's own, unclamped; the shaders wrap it into that tile's
   * rectangle, `tileRects[(n - 1) * 4 ...]`, per pixel. See `planTiling`.
   */
  uvTiles?: Uint16Array | null;
  /**
   * Each tile's x, y, width, height in the atlas; a negative size clamps that axis. Painted ground's blend sets
   * follow the tiles (`blendTable`): a vertex whose tile number points at one blends the set's layers by `uvBlend`.
   */
  tileRects?: Float32Array | null;
  /**
   * Painted ground's layer weights, one word a vertex: the share of the vertex's blend set's layer with slot k in
   * byte k (little end first), 255 the whole. Absent or null when nothing blends; read only where `uvTiles` points
   * at a blend set.
   */
  uvBlend?: Uint32Array | null;
  /** Every texture the level carries, packed into one encoded image. */
  atlas?: Blob | null;
  /**
   * The textures' normal, roughness and metal maps, cell for cell where `atlas` has the images at half its size
   * (`data/atlas.ts` `composeSurface`; raw, or encoded in the library). Absent when no image has any: the level
   * then draws exactly as it did before surfaces existed.
   */
  surface?: Blob | null;
  /**
   * Draw the ground with its texture.
   *
   * On by default where a texture exists, which is the opposite of the colour
   * switch above and deliberately so. Colour is a by-product of a scan; a
   * texture is in the file because someone exported it to be seen - an
   * extracted racetrack carries one precisely because geometry alone does not
   * show road from verge from grass. The brightness control still applies,
   * which is how to quieten it under the heat; Desaturate is the map image's
   * control and a 3D level's shader does not read it.
   */
  showTexture?: boolean;
  /** Ground triangles. */
  indices: Uint32Array;
  /**
   * Structure triangles and their edges. Optional so a level with no structures,
   * or one restored from an older library entry, is still a valid level.
   */
  structureIndices?: Uint32Array;
  /**
   * How many of `structureIndices`' last indices are glass (a `BLEND` material's parts, `modelParse.ts` `isGlass`):
   * never in the structures' opaque, depth or edge draws, drawn last and see-through (`LEVEL_GLASS_OPACITY`), so what
   * stands behind a window shows through it. Absent: none (and on library entries saved before glass was kept apart).
   */
  structureGlass?: number;
  structureEdges?: Uint32Array;
  /**
   * Water surfaces: lakes, rivers, the sea.
   *
   * Its own set rather than part of the ground, because the two want opposite
   * shading. Water is level by definition, so slope shading has nothing to say
   * about it and a contour line across a lake is nonsense — while the ground
   * needs both to be readable at all. Optional: most levels have no water, and
   * library entries saved before this existed have none recorded.
   */
  waterIndices?: Uint32Array;
  /**
   * Navigation meshes (`nav:walkable`): where one can stand.
   *
   * Never drawn. A nav mesh is draped over the ground it describes, coplanar
   * with it, and drawn as ground the two fight for every pixel - the hard-edged
   * patches, one per nav triangle, that covered the playable area of a textured
   * level. Kept so a click can say whether a spot is walkable.
   */
  navIndices?: Uint32Array;
  triangles: number;
  structureTriangles?: number;
  waterTriangles?: number;
  /** Triangles before simplification, for reporting. */
  sourceTriangles: number;
  sourceStructureTriangles?: number;
  /** Vertices of the file left out as broken (not finite, or absurdly far from the rest), and how far the furthest lay; the level panel warns. */
  droppedVertices?: { vertices: number; distance: number };
  /**
   * Part names and how each was classified, so the guess can be inspected.
   *
   * Optional because entries saved to the library before the ground/structure
   * split existed have no part detail; a missing list must degrade to "no
   * classification to show" rather than crash the panel.
   */
  partNames?: string[];
  partClasses?: Array<'ground' | 'structure' | 'water'>;
  partReasons?: string[];
  /**
   * Which source part each triangle came from, per index set: (part, end)
   * pairs over the set's triangles in order, `end` exclusive, `part` an index
   * into `partNames`.
   *
   * What lets a click on the level say "nav:walkable" rather than just
   * "ground". Null for a set the simplifier rebuilt - its triangles no longer
   * belong to any one part - and absent on library entries, which keep no part
   * detail at all.
   */
  partRuns?: { ground: Uint32Array | null; structure: Uint32Array | null; water: Uint32Array | null; nav?: Uint32Array | null };
  /**
   * Each part's bounding box, six floats (min xyz, max xyz) per part, for
   * naming a click on a simplified set by the smallest box that holds it.
   */
  partBounds?: Float32Array;
  /**
   * Which vertices are which breakable object's (`data/breakables.ts`): what the replay's destruction takes out of
   * the level's triangles and draws on its own (`levelDamage.ts`). Kept in the library. Absent on a level whose file
   * names no breakable parts, that was simplified as it was imported, or that was saved before they were kept.
   */
  breakables?: Breakables | null;
  bounds: Bounds;
  /**
   * The open data a world backdrop was built from (src/world), whose credit the
   * canvas shows for as long as the level is shown. Absent on every other level.
   */
  credits?: LevelCredit[];
  /**
   * Where a world backdrop sits on the earth: the plane it was built on and
   * the axis mapping it went through. Data on another reference moves it
   * (src/world/reproject). Absent on every other level.
   */
  placement?: GeoPlacement;
  /** A world backdrop's place names (towns, airfields), written over the view. */
  labels?: WorldLabel[];
  /**
   * A streamed theatre: its ground comes as tiles round the camera
   * (src/world/stream), and these are the options they are built with.
   * Absent on a backdrop built once.
   */
  stream?: { theatre: string; runways: boolean; imagery: boolean; dcs?: DcsGroundData | null };
  /**
   * A tiled terrain (src/world/terrainStream.ts): the ground drawn from its
   * height tiles round the camera, the placed objects as instanced boxes (or, once
   * loaded from the level's .glb, as its own structures: `cullStructures`), the
   * sea as a world tile. The level's ground and water arrays are then empty. Absent on every other level.
   */
  terrain?: TerrainStream;
  /**
   * The structures are a tiled terrain's placed objects in order of place (`withTerrainObjects`): WebGPU and WebGL2
   * cut them into small slabs (`CULL_SLAB_BYTES`) and draw only those in view and within reach of the camera
   * (`objectReach`), as the boxes were. The desktop app's viewport draws them all.
   */
  cullStructures?: boolean;
  /**
   * The level's plants (`render/plants.ts`): trees and bushes from the file's `plants:*` nodes, drawn instanced and
   * by patches of the map, never part of the triangles above. Absent on a level without (and on library entries).
   */
  plants?: LevelPlants | null;
  /** Draw the plants; unset is on. */
  showPlants?: boolean;

  // Ground appearance.
  opacity: number;
  desaturate: number;
  brightness: number;

  // Structure appearance. Transparent, so you can see the data inside a
  // building, but solid enough to read as a volume — once heat is correctly
  // hidden behind geometry, a nearly invisible wall blocking it looks like the
  // heat vanishing for no reason. Optional so a partially-specified level still
  // renders, using the fallbacks in `structureDraw`.
  structureOpacity?: number;
  /** The look of a solid map while it is glass or lines (`ui/docks/walls.ts`), to go back to. */
  solidLook?: { opacity: number; groundWireOpacity?: number; structureOpacity?: number; showStructureWire?: boolean };
  structureWireOpacity?: number;
  /** Wireframe tint, sRGB 0..1. */
  structureTint?: [number, number, number];
  showStructureFaces?: boolean;
  showStructureWire?: boolean;
  /**
   * Shade structures by their face normals rather than their vertex normals.
   *
   * An exported level is welded: one vertex where the eight triangles of a box
   * corner meet, and no normals in the file, so the only normal the viewer can
   * derive is the average of everything meeting at that point. That rounds off
   * every corner of every box, and a city of boxes reads as melted foil — which
   * looks exactly like the exporter having produced bad geometry, and is not.
   */
  flatStructures?: boolean;
  /**
   * Draw structures solid, in their own texture and colour, instead of as a
   * tinted shell.
   *
   * For a level whose structures were exported with textures - an extracted
   * racetrack's kerbs, guardrails, tyre walls and signs, which are not
   * buildings to see heat inside but the edges of the track the heat runs
   * between. A shell tinted cyan says "something is here"; the armco's own
   * grey and the tyre wall's own paint say what. Off, or absent, keeps the shell,
   * so a level saved before this existed looks as it did.
   */
  structureTexture?: boolean;
  /**
   * The structure parts carry their own colours per vertex (a level extracted
   * with each object's paint, COLOR_0): `structureTexture` then draws them in
   * those colours even without a texture.
   */
  structureColours?: boolean;
  /** Water appearance. Flat-shaded on purpose; see `waterDraw`. Unset is `DEFAULT_WATER_OPACITY`. */
  waterOpacity?: number;
  waterTint?: [number, number, number];
  showWater?: boolean;
  /** Draw the ground as wireframe too, for a fully schematic look. */
  wireframe: boolean;
  /**
   * Opacity of the ground's triangle edges, drawn on top of the shaded ground.
   *
   * Distinct from `wireframe`, which replaces the surface. Overlaying is what
   * makes a traced terrain readable — you can see the shape *and* how coarsely
   * it was sampled, and the surface still occludes the heat behind it.
   */
  groundWireOpacity?: number;

  /**
   * Relief cues for the ground. Every field optional and filled in by
   * `reliefDraw` from the level's own height range, so a level restored from the
   * library before these existed still gets sensible ones.
   */
  relief?: {
    slope?: number;
    contourSpacing?: number;
    contourStrength?: number;
    contourIndexEvery?: number;
    elevationRange?: number;
    lowY?: number;
    highY?: number;
  };
}

export type Level = ImageLevel | ModelLevel;

/**
 * How much relief the ground shows, with defaults derived from the level itself.
 *
 * The contour interval is the part that cannot be a fixed number: 10m lines are
 * right for a hillside and useless on a 2m-deep quarry floor or a 900m mountain.
 * So it comes from the level's own height range, rounded to something a person
 * would choose, and every field stays overridable.
 */
export function reliefDraw(level: ModelLevel): {
  slope: number;
  contourSpacing: number;
  contourStrength: number;
  contourIndexEvery: number;
  elevationRange: number;
  lowY: number;
  highY: number;
} {
  const lowY = level.relief?.lowY ?? level.bounds.minY;
  const highY = level.relief?.highY ?? level.bounds.maxY;
  return {
    slope: level.relief?.slope ?? 0.55,
    contourSpacing: level.relief?.contourSpacing ?? niceContourSpacing(highY - lowY),
    contourStrength: level.relief?.contourStrength ?? 0.35,
    contourIndexEvery: level.relief?.contourIndexEvery ?? 5,
    elevationRange: level.relief?.elevationRange ?? 0.5,
    lowY,
    highY,
  };
}

/**
 * A contour interval that puts roughly forty lines across the level's height.
 *
 * Rounded to a 1/2/5 x 10^n step, the same way a map legend would: 25m, not
 * 23.7m. Forty lines is dense enough to show a shallow slope and sparse enough
 * not to fill a cliff face with black.
 */
export function niceContourSpacing(heightRange: number): number {
  const target = Math.max(1e-3, heightRange) / 40;
  const power = Math.pow(10, Math.floor(Math.log10(target)));
  const scaled = target / power;
  const step = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10;
  return step * power;
}

/**
 * Structure appearance with defaults filled in.
 *
 * Every field is optional on the level so a partially-specified or
 * older-generation level still renders; resolving them in one place keeps that
 * tolerance out of the renderers.
 */
/**
 * Whether any structure triangle carries a texture.
 *
 * Decides how a freshly imported level's structures start out: an extracted
 * racetrack's guardrails and tyre walls come with their own textures and want to
 * be seen in them, while a city exported as grey boxes wants the shell. A vertex
 * with no texture has its UV set to -1; one textured vertex is enough. A tiled
 * vertex is textured whatever its UV, which may well be negative.
 */
export function structuresTextured(
  structureIndices: Uint32Array | undefined,
  uvs: Float32Array | null | undefined,
  uvTiles?: Uint16Array | null,
): boolean {
  if (!structureIndices || !uvs) return false;
  for (let i = 0; i < structureIndices.length; i++) {
    const v = structureIndices[i];
    if (uvs[v * 2] >= 0 || (uvTiles && uvTiles[v] > 0)) return true;
  }
  return false;
}

/** Whether the structure parts have colours of their own: some structure vertex not white (colours x, y, z per vertex; a tint, `levelTint.ts`, by the colour it stands for). */
export function structuresColoured(structureIndices: Uint32Array | undefined, colours: Float32Array | null | undefined): boolean {
  if (!structureIndices || !colours) return false;
  const step = Math.max(1, Math.floor(structureIndices.length / 20000));
  for (let i = 0; i < structureIndices.length; i += step) {
    const o = structureIndices[i] * 3;
    if (unmarked(colours[o]) < 0.98 || unmarked(colours[o + 1]) < 0.98 || unmarked(colours[o + 2]) < 0.98) return true;
  }
  return false;
}

/**
 * The level's atlas when something draws from it: the level's own UVs, or a placed kind's shapes (`plants.ts`,
 * whose images the model worker packs into the same atlas). Null otherwise. Every renderer loads it on this.
 */
export function levelAtlas(level: Pick<ModelLevel, 'atlas' | 'uvs' | 'plants'>): Blob | null {
  return level.atlas && (level.uvs || plantsTextured(level.plants)) ? level.atlas : null;
}

/** Placed kinds drawn as structures (`PlantKind.structure`), with any of their shapes textured. */
export function plantStructuresTextured(p: LevelPlants | null | undefined): boolean {
  if (!p || !plantStructures(p)) return false;
  return plantsTextured({ ...p, kinds: p.kinds.slice(p.firstStructure) });
}

/**
 * Whether the placed kinds drawn as structures have colours of their own: `structuresColoured` for them. A shape the
 * file gives no colour (`PlantShape.bare`) has none, whatever grey stands in for it.
 */
export function plantStructuresColoured(p: LevelPlants | null | undefined): boolean {
  if (!p) return false;
  for (const k of p.kinds.slice(p.firstStructure)) {
    const { bare, colours } = k.lods[0];
    if (bare) continue;
    const step = Math.max(1, Math.floor(colours.length / 3 / 2000)) * 3;
    for (let i = 0; i + 2 < colours.length; i += step) if (unmarked(colours[i]) < 0.98 || unmarked(colours[i + 1]) < 0.98 || unmarked(colours[i + 2]) < 0.98) return true;
  }
  return false;
}

/** Placements and kinds of a level's plants, those drawn as plants and those drawn as structures apart. */
export function plantCounts(p: LevelPlants | null | undefined): { plants: number; plantKinds: number; structures: number; structureKinds: number } {
  const out = { plants: 0, plantKinds: 0, structures: 0, structureKinds: 0 };
  if (!p) return out;
  const first = p.firstStructure;
  out.plantKinds = first;
  out.structureKinds = p.kinds.length - first;
  for (let e = 0; e < p.entries; e++) {
    if (p.entryKind[e] < first) out.plants += p.entryCount[e];
    else out.structures += p.entryCount[e];
  }
  return out;
}

/** Triangles of the placed kinds drawn as structures, each placement in its finest shape: buildings as the level has them. */
export function placedStructureTriangles(p: LevelPlants | null | undefined): number {
  if (!p) return 0;
  let n = 0;
  for (let e = 0; e < p.entries; e++) {
    const k = p.entryKind[e];
    if (k >= p.firstStructure) n += p.entryCount[e] * Math.floor(p.kinds[k].lods[0].indices.length / 3);
  }
  return n;
}

/** Triangles of all a level's structures: baked into it and placed. */
export function levelStructureTriangles(l: Pick<ModelLevel, 'structureTriangles' | 'structureIndices' | 'plants'>): number {
  return (l.structureTriangles ?? (l.structureIndices?.length ?? 0) / 3) + placedStructureTriangles(l.plants);
}

const placedSurfaces = new WeakMap<ModelLevel, ModelLevel>();
/** Placed corners and indices written between yields. */
const PLACED_STEP = 200_000;

/**
 * The level's surface with its placed structures in it (the kinds drawn as structures: a baked level's cells, an
 * extractor's buildings), each at every place in its finest shape: what a click, a layout's objectives and the labels
 * on them meet, as they met the same buildings baked into the level. The level's own vertices first, so its indices
 * stay valid, the placed shapes' after them, their triangles added to the structures'. Made a slice at a time and
 * kept per level; the level itself when it has none.
 */
export function* placedSurfaceSteps(level: ModelLevel): Generator<void, ModelLevel, void> {
  const p = level.plants;
  if (!p || !plantStructures(p)) return level;
  const kept = placedSurfaces.get(level);
  if (kept) return kept;
  let nv = 0;
  let ni = 0;
  for (let e = 0; e < p.entries; e++) {
    const k = p.entryKind[e];
    if (k < p.firstStructure) continue;
    const shape = p.kinds[k].lods[0];
    nv += p.entryCount[e] * (shape.vertices.length / 6);
    ni += p.entryCount[e] * shape.indices.length;
  }
  const own = level.structureIndices ?? new Uint32Array(0);
  const vertices = new Float32Array(level.vertices.length + nv * 6);
  vertices.set(level.vertices);
  const structureIndices = new Uint32Array(own.length + ni);
  structureIndices.set(own);
  let v = level.vertices.length / 6;
  let i = own.length;
  let work = 0;
  const m = p.instances;
  const hidden = p.hidden?.parts ?? null;
  const once = hidden ? placedOnce(p) : null;
  for (let e = 0; e < p.entries; e++) {
    const k = p.entryKind[e];
    if (k < p.firstStructure) continue;
    const shape = p.kinds[k].lods[0];
    const { vertices: sv, indices: si } = shape;
    const n = sv.length / 6;
    for (let tree = p.entryFirst[e], end = tree + p.entryCount[e]; tree < end; tree++) {
      const o = tree * PLANT_FLOATS;
      for (let c = 0; c < n; c++) {
        placedCorner(m, o, sv, c * 6, vertices, (v + c) * 6);
      }
      // What a replay struck stands on its own now (`levelDamage.ts`): no triangle of it here (all at one corner).
      const own = hidden && once![k] ? shape.partOf : null;
      const gone = hidden && p.treePart ? hidden.has(p.treePart[tree]) : false;
      for (let j = 0; j < si.length; j += 3) {
        const out = gone || (own ? hidden!.has(partOfCorners(own[si[j]], own[si[j + 1]], own[si[j + 2]])) : false);
        for (let c = 0; c < 3; c++) structureIndices[i + j + c] = out ? v : si[j + c] + v;
      }
      v += n;
      i += si.length;
      work += n + si.length;
      if (work >= PLACED_STEP) {
        work = 0;
        yield;
      }
    }
  }
  const out: ModelLevel = { ...level, vertices, structureIndices };
  placedSurfaces.set(level, out);
  return out;
}

export function structureDraw(level: ModelLevel): {
  faceOpacity: number;
  wireOpacity: number;
  tint: [number, number, number];
  showFaces: boolean;
  showWire: boolean;
  flat: boolean;
  textured: boolean;
} {
  // Placed kinds drawn as structures count: a level whose buildings are all placed kinds has them all the same.
  const hasStructures = (level.structureIndices?.length ?? 0) > 0 || plantStructures(level.plants);
  return {
    textured: level.structureTexture === true && (!!levelAtlas(level) || (level.structureColours === true && (!!level.colours || plantStructures(level.plants)))),
    faceOpacity: level.structureOpacity ?? 0.25,
    wireOpacity: level.structureWireOpacity ?? 0.5,
    tint: level.structureTint ?? [0.35, 0.85, 1],
    showFaces: hasStructures && (level.showStructureFaces ?? true),
    // A placed kind's edges are built when first shown (`plantEdges.ts`).
    showWire:
      ((level.structureEdges?.length ?? 0) > 0 || plantStructures(level.plants)) && (level.showStructureWire ?? true),
    // On by default. Every exported level is welded, and an imported OBJ or PLY
    // that shipped its own split normals is unaffected — its faces already have
    // one normal each, so taking that normal from the derivatives instead
    // returns the same answer.
    flat: level.flatStructures ?? true,
  };
}

/**
 * How a level's plants are drawn (`LevelDraw.plants`): shown when it has any drawn as plants and they are on; in
 * their own colours when the level shows colour anywhere (its texture, its captured colour, structures in their own
 * paint), else in the level's grey, so a grey map under the heat stays grey; from their texture with the level's
 * texture switch. The kinds drawn as structures follow the structures' switches instead (`structureDraw`).
 */
export function plantsDraw(level: ModelLevel, structure: { textured: boolean }): { show: boolean; colour: boolean; texture: boolean } {
  const p = level.plants;
  const any = !!p && p.count > 0 && p.firstStructure > 0;
  const atlas = !!levelAtlas(level);
  return {
    show: any && level.showPlants !== false,
    colour: (level.showTexture !== false && atlas) || (level.showColours === true && !!level.colours) || structure.textured,
    texture: atlas && level.showTexture !== false && plantsTextured(p),
  };
}

/**
 * Whether a level's structures stand in front of the heat: only where they are drawn. A mesh of the level follows
 * the "Shell faces" switch, a streamed world tile's mesh (and its boxes) the tiles' own. Hidden walls hid the heat
 * behind them all the same - the depth seal, the structure-depth target and the peeled layers took every wall - so a
 * room with its walls switched off stayed dark (user test 2026-12-12, H3). The edges alone (wireframe) are a cage
 * you look through: they occlude nothing.
 */
export function structuresOcclude(level: { structure: { showFaces: boolean }; tiles: { faces: boolean } }, tile: boolean): boolean {
  return tile ? level.tiles.faces : level.structure.showFaces;
}

/**
 * How opaque a level's glass is drawn (times the structures' face opacity): what the extracted levels' glass says
 * (`baseColorFactor` alpha 0.35 to 0.4). One figure for every renderer (`native/crates/viewport`: `GLASS_OPACITY`).
 */
export const LEVEL_GLASS_OPACITY = 0.4;

/** The structure indices drawn solid: all but the glass at their end (`ModelLevel.structureGlass`). */
export function solidStructureCount(length: number, glass: number | undefined): number {
  return Math.max(0, length - Math.min(length, glass ?? 0));
}

/**
 * How opaque water is until someone moves its slider. One figure for the slider
 * and the renderer both, so what the panel shows is what is drawn; why 60% is in
 * `waterDraw`.
 */
export const DEFAULT_WATER_OPACITY = 0.6;

/**
 * How water is drawn: flat, plain, and slightly cool.
 *
 * Deliberately the shading the ground used to have and no longer does. Relief
 * cues exist to make terrain legible — slope darkening, contour lines, an
 * elevation ramp — and every one of them is either meaningless or actively wrong
 * on a surface that is level by definition: nothing to darken, no height for a
 * contour to follow, one value for the whole ramp. A flat lambert plane reads
 * correctly as still water, which is why the old look was described as "fine for
 * the water" at the same moment it was rejected for the ground.
 *
 * More opaque than structures, which are glass so the heat inside shows, but not
 * opaque: the reason is with the opacity below.
 */
export function waterDraw(level: ModelLevel): {
  opacity: number;
  tint: [number, number, number];
  show: boolean;
} {
  return {
    // Not opaque. An ocean plane covers everything below sea level, and on a
    // coastal map that is a large part of the terrain — the seabed, the beaches,
    // the harbour floor. Hiding it entirely is what real water does and the wrong
    // answer for a map you are reading positions off: at 60% the coastline and
    // the ground under the shallows still show through, and the surface still
    // reads unmistakably as water.
    opacity: level.waterOpacity ?? DEFAULT_WATER_OPACITY,
    // Just off grey. The level is drawn desaturated so the heat is the only
    // saturated thing on screen, and a vivid blue lake would compete with it —
    // but water that is exactly the same grey as the ground is invisible, which
    // is the state this started from.
    tint: level.waterTint ?? [0.55, 0.72, 0.86],
    show: (level.waterIndices?.length ?? 0) > 0 && (level.showWater ?? true),
  };
}

/**
 * Whether two levels would upload the same thing to the GPU.
 *
 * A level setting (a face opacity, a contour spacing) makes a new level object around the
 * same arrays, and only the geometry is ever uploaded: settings reach the renderer every
 * frame. Uploading again for one cost 3.6 s per slider step on a level of 24M triangles,
 * most of it rebuilding the ground's edges.
 */
export function sameLevelUpload(a: Level | null, b: Level | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.kind === 'image') return b.kind === 'image' && a.bitmap === b.bitmap;
  if (b.kind !== 'model') return false;
  return (
    a.vertices === b.vertices &&
    a.indices === b.indices &&
    a.colours === b.colours &&
    a.uvs === b.uvs &&
    a.uvTiles === b.uvTiles &&
    a.tileRects === b.tileRects &&
    a.uvBlend === b.uvBlend &&
    a.atlas === b.atlas &&
    a.surface === b.surface &&
    a.structureIndices === b.structureIndices &&
    a.structureEdges === b.structureEdges &&
    a.waterIndices === b.waterIndices &&
    a.plants === b.plants
  );
}

/**
 * Line-list indices for a wireframe over `indices`.
 *
 * Shared edges are emitted once. Without deduplication a closed mesh yields two
 * lines per edge, which both doubles the geometry and makes every edge visibly
 * denser than it should be once the lines are translucent.
 *
 * Lives here rather than beside the classifier because both the ground and the
 * structures need it, and the ground's is built on demand in the renderer: a
 * level is usually looked at shaded, and paying a million Set operations at load
 * time for a toggle nobody turned on is not worth it.
 */
export function buildEdgeList(indices: Uint32Array): Uint32Array {
  const triangles = Math.floor(indices.length / 3);
  if (triangles === 0) return new Uint32Array(0);

  // Bucketed by the lower vertex of each edge, rather than a Set or a sort.
  //
  // The obvious version - pack each edge into a number, dedupe through a
  // `Set<number>` - failed outright on a 463 MB export with "Set maximum size
  // exceeded": V8 caps a Set at 2^24 entries, and a mesh has three edges per
  // triangle before deduplication. Sorting the packed keys had no ceiling but
  // took 8 s for 24M triangles (73M doubles). A counting sort by the lower
  // vertex is linear: one count, one fill, then each vertex's few higher
  // neighbours sorted and deduplicated in place - the same edges, in the same
  // order (by lower vertex, then higher), in a second or so and half the memory.
  const n = triangles * 3;
  let maxV = 0;
  for (let i = 0; i < n; i++) if (indices[i] > maxV) maxV = indices[i];
  const start = new Uint32Array(maxV + 2);
  for (let i = 0; i < n; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    start[(a < b ? a : b) + 1]++;
    start[(b < c ? b : c) + 1]++;
    start[(c < a ? c : a) + 1]++;
  }
  for (let v = 0; v <= maxV; v++) start[v + 1] += start[v];
  const his = new Uint32Array(n);
  const cursor = start.slice(0, maxV + 1);
  for (let i = 0; i < n; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    if (a < b) his[cursor[a]++] = b;
    else his[cursor[b]++] = a;
    if (b < c) his[cursor[b]++] = c;
    else his[cursor[c]++] = b;
    if (c < a) his[cursor[c]++] = a;
    else his[cursor[a]++] = c;
  }
  // Each bucket sorted and its repeats dropped, in place; `cursor` then marks each bucket's unique end.
  let unique = 0;
  for (let v = 0; v <= maxV; v++) {
    const s0 = start[v];
    const s1 = start[v + 1];
    if (s1 - s0 > 24) his.subarray(s0, s1).sort();
    else {
      for (let i = s0 + 1; i < s1; i++) {
        const x = his[i];
        let j = i - 1;
        while (j >= s0 && his[j] > x) {
          his[j + 1] = his[j];
          j--;
        }
        his[j + 1] = x;
      }
    }
    let w = s0;
    for (let i = s0; i < s1; i++) if (i === s0 || his[i] !== his[i - 1]) his[w++] = his[i];
    cursor[v] = w;
    unique += w - s0;
  }
  const out = new Uint32Array(unique * 2);
  let o = 0;
  for (let v = 0; v <= maxV; v++) {
    for (let i = start[v]; i < cursor[v]; i++) {
      out[o++] = v;
      out[o++] = his[i];
    }
  }
  return out;
}

/** World-space rectangle a map image covers. */
export interface MapQuad {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  y: number;
  /** True when the pixel-to-world mapping is degenerate. */
  degenerate: boolean;
}

/**
 * Solve the two anchors for the image's world footprint.
 *
 * Degenerate anchors (same pixel column or row) cannot determine a scale, so
 * they are reported rather than producing an infinity that would put the map
 * geometry at NaN and take the whole frame with it.
 */
export function mapQuadFromAnchors(level: ImageLevel): MapQuad {
  const [a, b] = level.anchors;
  const dpx = b.px - a.px;
  const dpy = b.py - a.py;
  const degenerate = Math.abs(dpx) < 1e-6 || Math.abs(dpy) < 1e-6;
  if (degenerate) {
    return { minX: -1, maxX: 1, minZ: -1, maxZ: 1, y: level.elevation, degenerate: true };
  }

  const scaleX = (b.worldX - a.worldX) / dpx;
  const scaleZ = (b.worldZ - a.worldZ) / dpy;
  // World position of pixel (0,0) and of (width,height).
  const x0 = a.worldX - a.px * scaleX;
  const x1 = x0 + level.width * scaleX;
  const z0 = a.worldZ - a.py * scaleZ;
  const z1 = z0 + level.height * scaleZ;

  return {
    minX: Math.min(x0, x1),
    maxX: Math.max(x0, x1),
    minZ: Math.min(z0, z1),
    maxZ: Math.max(z0, z1),
    y: level.elevation,
    degenerate: false,
  };
}

/**
 * Anchors that stretch the image across the data's own footprint.
 *
 * The common case by a wide margin: someone has a map screenshot and the
 * telemetry that goes with it, and no interest in typing coordinates. Getting it
 * roughly right immediately and offering the anchors for correction beats
 * demanding the anchors first.
 */
export function anchorsFromBounds(
  width: number,
  height: number,
  bounds: Bounds,
  flipZ: boolean,
): [MapAnchor, MapAnchor] {
  const z0 = flipZ ? bounds.maxZ : bounds.minZ;
  const z1 = flipZ ? bounds.minZ : bounds.maxZ;
  return [
    { px: 0, py: 0, worldX: bounds.minX, worldZ: z0 },
    { px: width, py: height, worldX: bounds.maxX, worldZ: z1 },
  ];
}

/** Metres per pixel, for showing the user the implied scale. */
export function mapScale(level: ImageLevel): { x: number; z: number } {
  const q = mapQuadFromAnchors(level);
  return {
    x: (q.maxX - q.minX) / Math.max(1, level.width),
    z: (q.maxZ - q.minZ) / Math.max(1, level.height),
  };
}

/**
 * Decode an image file, downscaling anything the GPU cannot hold.
 *
 * Map exports are routinely 8k or 16k squares; a texture larger than
 * MAX_TEXTURE_SIZE fails to allocate rather than degrading, so the resize
 * happens here where it can be reported.
 */
export async function decodeMapImage(
  file: File,
  maxSize: number,
): Promise<{ bitmap: ImageBitmap; scaled: boolean; sourceWidth: number; sourceHeight: number }> {
  const probe = await createImageBitmap(file);
  const { width, height } = probe;
  const longest = Math.max(width, height);
  if (longest <= maxSize) {
    return { bitmap: probe, scaled: false, sourceWidth: width, sourceHeight: height };
  }
  const k = maxSize / longest;
  const resized = await createImageBitmap(probe, {
    resizeWidth: Math.max(1, Math.round(width * k)),
    resizeHeight: Math.max(1, Math.round(height * k)),
    resizeQuality: 'high',
  });
  probe.close();
  return { bitmap: resized, scaled: true, sourceWidth: width, sourceHeight: height };
}

