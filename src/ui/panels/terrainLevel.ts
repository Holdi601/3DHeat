import type { ModelLevel } from '../../render/level';
import { modelLoader, type LoadedModel } from '../../data/modelLoader';
import type { ModelUrl } from '../../data/modelParse';
import { useStore } from '../../state/store';
import { blobReader, parseTerrainIndex, urlReader, type TerrainReader } from '../../world/terrainFormat';
import { TerrainStream } from '../../world/terrainStream';
import { modelLevelFrom } from './LevelPanel';

/**
 * A tiled terrain (`<Level>.terrain.json` + `.terrain.bin`, src/world/terrainFormat.ts)
 * as the level: no arrays of its own - the ground comes from the height tiles
 * round the camera, the placed objects as instanced boxes (until the level's .glb gives them as
 * their own models, `withTerrainObjects`), the sea as a world tile - only its
 * extent and the look a big extracted map wants (in its ground's colours, the
 * relief scaled to its heights, building edges off).
 */
export function terrainLevel(name: string, stream: TerrainStream): ModelLevel {
  const ix = stream.index;
  const [minX, minZ, maxX, maxZ] = ix.extent;
  const minY = Math.min(ix.heights.min, ix.water?.y ?? Infinity);
  const bounds = { minX, minY, minZ, maxX, maxY: ix.heights.max, maxZ };
  const empty = new Uint32Array(0);
  const base = modelLevelFrom(name, {
    vertices: new Float32Array(0),
    colours: null,
    uvs: null,
    atlas: null,
    indices: empty,
    structureIndices: empty,
    structureEdges: empty,
    waterIndices: empty,
    triangles: 0,
    structureTriangles: ix.instances?.count ? ix.instances.count * 12 : 0,
    waterTriangles: 0,
    sourceTriangles: 0,
    sourceStructureTriangles: 0,
    error: 0,
    partNames: [],
    partClasses: [],
    partReasons: [],
    partRuns: { ground: null, structure: null, water: null, nav: null },
    bounds,
    groundBand: { minY: Math.max(ix.heights.min, ix.water?.y ?? -Infinity), maxY: ix.heights.max },
  });
  return {
    ...base,
    terrain: stream,
    // The ground in its classes' colours (beach, rock, roads ...), as the single-mesh level's texture drew it.
    showTexture: true,
    groundWireOpacity: 0,
    showStructureWire: false,
  };
}

/** Reads a tiled terrain's index and makes its level; `reader` reads the `.bin`. */
export async function openTerrainLevel(name: string, indexText: string, reader: TerrainReader): Promise<ModelLevel> {
  const index = parseTerrainIndex(JSON.parse(indexText));
  return terrainLevel(name, new TerrainStream(index, reader, name));
}

/**
 * Whether a level's .glb carries its placed objects as their own models: its
 * `asset.extras.objects` is `"meshes"` (Arma 3 maps tool 0.9.0 and later: a
 * mesh per model, a `structure:*` node per placement). Read from the file's
 * first few kilobytes, not the whole JSON (megabytes on a big island).
 */
export async function glbHasObjectMeshes(reader: TerrainReader): Promise<boolean> {
  const head = new DataView(await reader.range(0, 20));
  // "glTF", then the JSON chunk first ("JSON").
  if (head.byteLength < 20 || head.getUint32(0, true) !== 0x46546c67 || head.getUint32(16, true) !== 0x4e4f534a) return false;
  const text = new TextDecoder().decode(await reader.range(20, Math.min(head.getUint32(12, true), 16384)));
  const at = text.indexOf('"asset"');
  const open = at < 0 ? -1 : text.indexOf('{', at);
  if (open < 0) return false;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) {
      try {
        const asset = JSON.parse(text.slice(open, i + 1)) as { extras?: { objects?: unknown } };
        return asset.extras?.objects === 'meshes';
      } catch {
        return false;
      }
    }
  }
  return false;
}

/**
 * The tiled terrain level `level` with its placed objects from `objects` (the
 * .glb's `structure:*` nodes, every placement its own textured model): drawn as
 * the level's structures over the tiled ground by every renderer, and the
 * terrain's instanced boxes switched off. The ground's look as the person has
 * it now; null when the file has no objects (the boxes stay).
 */
export function withTerrainObjects(level: ModelLevel, objects: LoadedModel): ModelLevel | null {
  if (!level.terrain || objects.structureTriangles <= 0) return null;
  const empty = new Uint32Array(0);
  const own = modelLevelFrom(level.name, { ...objects, indices: empty, waterIndices: empty, triangles: 0, waterTriangles: 0, sourceTriangles: 0 });
  // The ground's look stays the terrain level's (and whatever the person set meanwhile).
  const ground = new Set<string>(['kind', 'name', 'terrain', 'indices', 'waterIndices', 'triangles', 'waterTriangles', 'sourceTriangles', 'showColours', 'showTexture', 'opacity', 'desaturate', 'brightness', 'wireframe', 'groundWireOpacity', 'relief', 'bounds']);
  const out: Record<string, unknown> = { ...level };
  for (const [k, v] of Object.entries(own)) if (!ground.has(k)) out[k] = v;
  const a = level.bounds;
  const b = objects.bounds;
  out.bounds = {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    minZ: Math.min(a.minZ, b.minZ),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
    maxZ: Math.max(a.maxZ, b.maxZ),
  };
  // In order of place (`ParseOptions.only`): drawn by patch, those out of view or reach left out.
  out.cullStructures = true;
  level.terrain.showObjects = false;
  return out as unknown as ModelLevel;
}

/**
 * Loads a tiled terrain level's placed objects from its .glb, in the model
 * worker, while the ground is already on screen; the level is swapped for the
 * one with them once they are in, if it is still the level then. Nothing
 * happens for a .glb without object meshes (the boxes stay).
 */
export async function loadTerrainObjects(level: ModelLevel, glb: File | ModelUrl): Promise<boolean> {
  try {
    const reader = 'url' in glb ? urlReader(glb.url) : blobReader(glb);
    if (!(await glbHasObjectMeshes(reader))) return false;
    if (useStore.getState().level !== level) return false;
    // At their full size: the file already keeps its objects to a budget.
    const objects = await modelLoader.load(glb, Infinity, undefined, undefined, 'structures');
    if (useStore.getState().level !== level) return false;
    const next = withTerrainObjects(level, objects);
    if (!next) return false;
    useStore.getState().setLevel(next);
    return true;
  } catch {
    // The boxes stay.
    return false;
  }
}
