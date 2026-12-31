/// <reference lib="webworker" />
import { distinctShapes, type LevelPlants, type PlantShape } from '../render/plants';
import { buildWireframe, classifyParts, setOfPart, splitByClass, type PartClass } from './classify';
import { blendImageUvs, blendTable, buildAtlas, type BuiltAtlas } from './atlas';
import { joinPlantUvs, splitPlantUvs } from './plantAtlas';
import { parseModel, type MeshBounds, type ModelUrl } from './modelParse';
import { breakableRanges, type Breakables } from './breakables';
import type { MirroredGame } from './frames';
import { errorMsg, msg, type Msg } from './msg';
import { compactSets, simplifyIndices, STRUCTURE_BUDGET_SHARE } from './simplify';
import { buffersIn } from './transferables';
import { takeApart, type Hole } from './bufferPieces';
import { shapeHash } from './shapeHash';
import { packParts, partBuffers, type PackedParts } from './partTable';
import { indexToSend, levelIndexBuffers, runToEnd, surfaceIndexSteps, type LevelIndex } from '../render/levelIndex';
import { placedGridSteps, placedShapeSteps, shapesToIndex } from '../render/placedPick';

/**
 * Model parsing, classification and simplification, off the main thread.
 *
 * A multi-million-triangle level takes seconds to parse and seconds more to
 * decimate. On the main thread that is a frozen viewport for the whole duration;
 * here the heat keeps rendering while a progress line moves.
 *
 * Progress, errors and the classifier's reasons go back as messages (see
 * msg.ts): a worker has no language, the model loader says them in the viewer's.
 */

export interface ModelRequest {
  id: number;
  /** The file, or where the worker fetches it itself (`ModelUrl`). */
  file: File | ModelUrl;
  /** Total triangle budget, split between ground and structures. */
  targetTriangles: number;
  /** Overrides for parts the classifier got wrong, by part name. */
  overrides?: Record<string, PartClass>;
  /** `structures`: only the file's placed objects (`ParseOptions`), for a tiled terrain's level. */
  only?: 'structures';
  /** The atlas's largest side (`atlasCeiling`); `ATLAS_MAX` when unset. */
  atlasMax?: number;
  /** The level's surface maps beside it (`<level>.surfaces.glb`), at Level detail: Full only (`surfaceFileFor`). */
  surfaces?: File | ModelUrl | null;
  /**
   * The drawn level's shape (`shapeHash`): the same file read again for its textures. Where the new level's shape is
   * the same, its geometry is not sent back (`sameShape`), only its textures.
   */
  sameShapeAs?: string;
}

export type ModelResponse =
  | { id: number; kind: 'progress'; label: Msg; fraction: number | null; bytes?: [number, number] }
  | {
      id: number;
      kind: 'done';
      /** The level's shape (`shapeHash`), for a later read of the same file for its textures (`sameShapeAs`). */
      shape: string;
      /** Where the buffers that came ahead (`piece`) go; a hole without a holder is one of this message itself. */
      holes?: (Omit<Hole, 'holder'> & { holder: Hole['holder'] | null })[];
      /**
       * The shape is the one asked about (`ModelRequest.sameShapeAs`): the geometry arrays are sent empty, the
       * textures (atlas, surface, tile places) as made.
       */
      sameShape?: boolean;
      vertices: Float32Array;
      /**
       * Per-vertex colour, or null when the source file carried none.
       *
       * Only reconstruction exports have it; an engine export has no colour to
       * give, and a level with none must stay null rather than become white, so
       * the viewer can tell "no colour" from "white colour" and grey the toggle
       * out instead of offering a switch that does nothing.
       */
      colours: Float32Array | null;
      /**
       * Per-vertex UV into `atlas`, -1 where untextured; null with no texture.
       * A tiled vertex's UV is its image's own instead - see `uvTiles`.
       */
      uvs: Float32Array | null;
      /** Per-vertex tile number, 0 where the UV is an atlas UV; null when nothing tiles. */
      uvTiles: Uint16Array | null;
      /** Each tile's rectangle in the atlas, four floats; null when nothing tiles. Painted ground's blend sets after them (`blendTable`). */
      tileRects: Float32Array | null;
      /** Painted ground's layer weights, four bytes a vertex (`ModelLevel.uvBlend`); null when nothing blends. */
      uvBlend: Uint32Array | null;
      /** Every texture the file carried, packed into one encoded image. */
      atlas: Blob | null;
      /** Their normal, roughness and metal maps, cell for cell at half the size (`composeSurface`); null without. */
      surface: Blob | null;
      /** The level's climate as the file says it (`RawMesh.env`). */
      env?: string;
      /** See `RawMesh.game`. */
      game?: MirroredGame;
      /** See `ModelLevel.says`. */
      says?: 'right' | 'scan';
      groundIndices: Uint32Array;
      structureIndices: Uint32Array;
      /** The structures' last indices that are glass (`ModelLevel.structureGlass`). */
      structureGlass: number;
      structureEdges: Uint32Array;
      waterIndices: Uint32Array;
      /** Navigation meshes, not drawn: see `NAV_PART`. */
      navIndices: Uint32Array;
      groundTriangles: number;
      structureTriangles: number;
      waterTriangles: number;
      sourceGroundTriangles: number;
      sourceStructureTriangles: number;
      /** Vertices left out as a broken file's (`RawMesh.droppedVertices`), and how far the furthest lay. */
      dropped?: { vertices: number; distance: number };
      error: number;
      bounds: MeshBounds;
      /**
       * Height range of the *ground* alone.
       *
       * Distinct from the level's bounds, and the difference is the whole point:
       * on a real map the bounds include 600m of towers over 200m of terrain, so
       * a contour interval derived from them is nine times too coarse and no
       * lines appear at all. The ground's own range is what the relief cues have
       * to be scaled to.
       */
      groundBand: { minY: number; maxY: number };
      /** The parts' names, classes and reasons, packed to be handed over (`partTable.ts`). */
      parts: PackedParts;
      /** Which part each triangle came from, per set; see `ModelLevel.partRuns`. */
      partRuns: { ground: Uint32Array | null; structure: Uint32Array | null; water: Uint32Array | null; nav: Uint32Array | null };
      /** Each part's box, six floats (min xyz, max xyz); see `ModelLevel.partBounds`. */
      partBounds: Float32Array;
      /** Which vertices are which breakable object's (`ModelLevel.breakables`); null without any. */
      breakables: Breakables | null;
      /** The file's plants, drawn instanced (`ModelLevel.plants`); null without. */
      plants: LevelPlants | null;
      /** With `sameShape`: the plants' tiles' places in the new atlas (`LevelPlants.tileRects`); null when none tile. */
      plantTileRects?: Float32Array | null;
    }
  /** One big buffer of the result, ahead of it (`bufferPieces.ts`); the page asks for the next (`ModelNext`). */
  | { id: number; kind: 'piece'; buffer: ArrayBuffer }
  /** The level's surface index (`levelIndex.ts`), after `done`: made here so the page has it when the camera first follows. */
  | { id: number; kind: 'index'; index: LevelIndex }
  | { id: number; kind: 'error'; message: Msg | string };

/** The page drew a frame since the last piece: send the next. */
export interface ModelNext {
  next: number;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;

let pageReady: (() => void) | null = null;

ctx.onmessage = async (ev: MessageEvent<ModelRequest | ModelNext>) => {
  if ('next' in ev.data) {
    pageReady?.();
    return;
  }
  const { id, file, targetTriangles, overrides, only, atlasMax, surfaces, sameShapeAs } = ev.data;
  const post = (r: ModelResponse, transfer?: Transferable[]) =>
    transfer ? ctx.postMessage(r, transfer) : ctx.postMessage(r);

  /** The result, its big buffers one a frame ahead of it. */
  const handOver = async (r: Extract<ModelResponse, { kind: 'done' }>, transfer: Transferable[]) => {
    const { rest, holes, pieces } = takeApart(r, transfer);
    for (const buffer of pieces) {
      const ready = new Promise<void>((done) => (pageReady = done));
      post({ id, kind: 'piece', buffer }, [buffer]);
      await ready;
    }
    const sent = new Set<unknown>(pieces);
    post({ ...rest, holes: holes.map((h) => (h.holder === rest ? { ...h, holder: null } : h)) }, transfer.filter((t) => !sent.has(t)));
  };

  try {
    post({ id, kind: 'progress', label: msg('data.modelWorker.parsing', { file: file.name }), fraction: null });
    // The file's bytes as they come, at most four times a second and at the end (the load line).
    let bytesAt = 0;
    const parsing = msg('data.modelWorker.parsing', { file: file.name });
    const onBytes = (done: number, total: number) => {
      const now = performance.now();
      if (done < total && now - bytesAt < 250) return;
      bytesAt = now;
      post({ id, kind: 'progress', label: parsing, fraction: null, bytes: [done, total] });
    };
    const raw = await parseModel(file, only ? { only, onBytes } : { onBytes }, surfaces);

    // Textures are packed before anything is simplified or compacted, so that
    // from here on a textured level is just one more per-vertex array riding
    // along with the colours.
    // The plants' textured shapes go into the same atlas, their vertices after the level's (`plantAtlas.ts`); the
    // level's own part of the UVs (null when only plants are textured) rides on as before.
    let atlas: BuiltAtlas | null = null;
    let levelUvs: { uvs: Float32Array | null; uvTiles: Uint16Array | null } = { uvs: null, uvTiles: null };
    /** Per blend set the tile number of its head in the tile table (`blendTable`), 0 for one left out. */
    let blendTiles: Uint16Array | null = null;
    const joined = raw.images?.length ? joinPlantUvs(raw.uvs, raw.imageOf, raw.plants) : null;
    // Painted ground's layers join the atlas as two corners each, so every layer gets its tile (`blendImageUvs`).
    const blendSets = raw.blendSets?.length && raw.blendOf && raw.blendWeights ? raw.blendSets : null;
    const blendImages = blendSets ? blendImageUvs(blendSets) : null;
    if (raw.images?.length && joined) {
      post({
        id,
        kind: 'progress',
        label: msg('data.modelWorker.packing', { count: raw.images.length }),
        fraction: null,
      });
      if (blendImages) {
        const n = joined.imageOf.length;
        const uvs = new Float32Array((n + blendImages.imageOf.length) * 2);
        uvs.set(joined.uvs.subarray(0, n * 2));
        uvs.set(blendImages.uvs, n * 2);
        const imageOf = new Int16Array(n + blendImages.imageOf.length);
        imageOf.set(joined.imageOf);
        imageOf.set(blendImages.imageOf, n);
        atlas = await buildAtlas(uvs, imageOf, raw.images, atlasMax);
        if (atlas) {
          const tileOf = new Map<number, number>();
          for (let i = 0; i < blendImages.imageOf.length; i++) tileOf.set(blendImages.imageOf[i], atlas.uvTiles?.[n + i] ?? 0);
          atlas.uvs = atlas.uvs.slice(0, n * 2);
          atlas.uvTiles = atlas.uvTiles ? atlas.uvTiles.slice(0, n) : null;
          if (atlas.uvTiles && atlas.tileRects) {
            const table = blendTable(blendSets!, (img) => tileOf.get(img) ?? 0, atlas.tileRects);
            atlas.tileRects = table.rects;
            blendTiles = table.setTile;
          }
        }
      } else atlas = await buildAtlas(joined.uvs, joined.imageOf, raw.images, atlasMax);
    }
    levelUvs = splitPlantUvs(atlas, joined, raw.plants);
    // In the atlas now (or drawn without): the file's own are done with.
    raw.uvs = raw.imageOf = null;
    raw.images = [];
    // A blended vertex carries its set's tile; its weights ride along with the other columns from here on.
    let levelBlend: Uint32Array | null = null;
    if (blendTiles && levelUvs.uvTiles && levelUvs.uvs && raw.blendOf && raw.blendWeights) {
      const of = raw.blendOf;
      const tiles = levelUvs.uvTiles;
      let any = false;
      for (let v = 0; v < of.length && v < tiles.length; v++) {
        const t = of[v] >= 0 ? blendTiles[of[v]] : 0;
        if (t > 0) {
          tiles[v] = t;
          any = true;
        }
      }
      if (any) levelBlend = raw.blendWeights;
    }

    post({
      id,
      kind: 'progress',
      label: msg('data.modelWorker.classifying', { count: raw.parts.length }),
      fraction: null,
    });
    const classification = classifyParts(raw);
    const classes = raw.parts.map(
      (p, i) => overrides?.[p.name] ?? classification.classes[i],
    );
    const split = splitByClass(raw, classes);
    // Each class has its own from here on; the file's would lie beside them until the end.
    raw.indices = new Uint32Array(0);
    const sourceGround = split.groundIndices.length / 3;
    const sourceStructure = split.structureIndices.length / 3;

    // Structures take the larger share: they are the many-small-objects half of
    // a level and lose their shape fastest under decimation.
    const structureBudget = Number.isFinite(targetTriangles)
      ? targetTriangles * STRUCTURE_BUDGET_SHARE
      : Infinity;
    const groundBudget = Number.isFinite(targetTriangles)
      ? targetTriangles * (1 - STRUCTURE_BUDGET_SHARE)
      : Infinity;

    post({
      id,
      kind: 'progress',
      label: msg('data.modelWorker.simplifyingGround', { count: sourceGround }),
      fraction: null,
    });
    const ground = await simplifyIndices(
      raw.vertices,
      split.groundIndices,
      groundBudget,
      undefined,
      levelUvs.uvs,
      levelUvs.uvTiles,
    );

    post({
      id,
      kind: 'progress',
      label: msg('data.modelWorker.simplifyingStructures', { count: sourceStructure }),
      fraction: null,
    });
    const structure = await simplifyIndices(
      raw.vertices,
      split.structureIndices,
      structureBudget,
      undefined,
      levelUvs.uvs,
      levelUvs.uvTiles,
    );

    post({ id, kind: 'progress', label: msg('data.modelWorker.wireframe'), fraction: null });
    const edges = buildWireframe(structure.indices);

    // Water is never decimated. A lake is a fan of eight triangles and a river a
    // strip of seventy, so the whole of it on a large map is a few thousand —
    // less than a rounding error against the ground, and there is nothing in a
    // flat polygon for a simplifier to remove without deleting the polygon.
    const waterIndices0 = split.waterIndices;
    // Nor is the navigation mesh, which is never drawn and only met by clicks.
    const navIndices0 = split.navIndices;

    // Glass goes after the structures, never decimated (a window is two triangles): the structures' last
    // `structureGlass` indices, drawn see-through (`ModelLevel.structureGlass`).
    const glass0 = split.glassIndices;
    const solid = laidTogether(structure.indices, glass0);
    // Every index set addresses one shared vertex buffer, so compaction has to
    // consider them together or one group's vertices would be discarded. It
    // happens in the sets and columns themselves (`compactSets`).
    const packed = compactSets({ vertices: raw.vertices, colours: raw.colours ?? null, uvs: levelUvs.uvs, uvTiles: levelUvs.uvTiles, blend: levelBlend }, [ground.indices, solid, waterIndices0, navIndices0]);
    raw.vertices = packed.vertices;
    raw.colours = packed.colours;
    const groundIndices = ground.indices;
    const structureIndices = solid;
    const waterIndices = waterIndices0;
    const navIndices = navIndices0;

    // Which part each triangle came from, for naming what a click hit. Only for
    // a set the simplifier left alone: `splitByClass` lays each class's parts
    // end to end in file order and compaction keeps the triangle order, so the
    // set's triangles are still runs of whole parts. A simplified set is one
    // new mesh with no such runs, and is named from the part boxes instead.
    const runsOf = (sets: ReturnType<typeof setOfPart>[], kept: boolean): Uint32Array | null => {
      if (!kept) return null;
      const out: number[] = [];
      let end = 0;
      for (const set of sets)
        raw.parts.forEach((part, i) => {
          if (setOfPart(part.name, classes[i], part.glass) !== set || part.count === 0) return;
          end += part.count / 3;
          out.push(i, end);
        });
      return new Uint32Array(out);
    };
    const partRuns = {
      ground: runsOf(['ground'], ground.skipped),
      // The glass after the structures, as they lie.
      structure: runsOf(['structure', 'glass'], structure.skipped),
      water: runsOf(['water'], true),
      nav: runsOf(['nav'], true),
    };
    const breakables = breakableRanges(raw.parts.map((p) => p.name), [
      { indices: groundIndices, runs: partRuns.ground },
      { indices: structureIndices, runs: partRuns.structure },
    ]);
    const partBounds = new Float32Array(raw.parts.length * 6);
    raw.parts.forEach((part, i) => {
      const b = part.bounds;
      partBounds.set([b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ], i * 6);
    });
    // The wireframe references the same vertices, so it is renumbered the same way.
    const structureEdges = edges;
    for (let i = 0; i < edges.length; i++) edges[i] = Math.max(0, packed.map[edges[i]] ?? -1);

    const parts = packParts(
      raw.parts.map((p) => p.name),
      classes,
      classification.why,
    );
    const tileRects = packed.uvTiles ? (atlas?.tileRects ?? null) : null;
    const uvBlend = packed.uvTiles ? packed.blend : null;
    const shape = shapeHash([packed.vertices, packed.colours, packed.uvs, packed.uvTiles, uvBlend, groundIndices, structureIndices, structureEdges, waterIndices, navIndices,
      // The placed things' shapes and places too: their texture coordinates move with the atlas where nothing tiles.
      ...(raw.plants ? [raw.plants.instances, ...distinctShapes(raw.plants).flatMap((s) => [s.vertices, s.colours, s.indices, s.uvs, s.tiles])] : []),
    ]);
    if (sameShapeAs && shape === sameShapeAs) {
      // The level drawn already: only its textures go back.
      const none = new Uint32Array(0);
      await handOver(
        {
          id,
          kind: 'done',
          shape,
          sameShape: true,
          vertices: new Float32Array(0),
          colours: null,
          uvs: null,
          uvTiles: null,
          tileRects,
          uvBlend: null,
          atlas: atlas?.atlas ?? null,
          surface: atlas?.surface ?? null,
          groundIndices: none,
          structureIndices: none,
          structureGlass: glass0.length,
          structureEdges: none,
          waterIndices: none,
          navIndices: none,
          groundTriangles: groundIndices.length / 3,
          structureTriangles: structureIndices.length / 3,
          waterTriangles: waterIndices.length / 3,
          sourceGroundTriangles: sourceGround,
          sourceStructureTriangles: sourceStructure,
          error: Math.max(ground.error, structure.error),
          bounds: raw.bounds,
          groundBand: { minY: 0, maxY: 1 },
          parts: packParts([], [], []),
          partRuns: { ground: null, structure: null, water: null, nav: null },
          partBounds: new Float32Array(0),
          breakables: null,
          plants: null,
          plantTileRects: raw.plants?.tileRects ?? null,
        },
        [...new Set<Transferable>([...(tileRects ? [tileRects.buffer] : []), ...(raw.plants?.tileRects ? [raw.plants.tileRects.buffer] : [])])],
      );
      return;
    }
    // The surface index's own copies of what it needs, made before the level's arrays go to the page; the grids over
    // them after, while the page already draws the level. The placements are too many to copy: sorted before.
    const plants = raw.plants ?? null;
    const placedIndex = runToEnd(placedGridSteps(plants));
    const placedShapes = placedIndex && plants ? copiesOf(shapesToIndex(placedIndex, plants)) : [];
    const forIndex = {
      vertices: packed.vertices.slice(),
      indices: groundIndices.slice(),
      structureIndices: structureIndices.slice(),
      waterIndices: waterIndices.slice(),
      navIndices: navIndices.slice(),
    };
    await handOver(
      {
        id,
        kind: 'done',
        shape,
        vertices: packed.vertices,
        colours: packed.colours,
        uvs: packed.uvs,
        uvTiles: packed.uvTiles,
        tileRects,
        uvBlend,
        atlas: atlas?.atlas ?? null,
        surface: atlas?.surface ?? null,
        ...(raw.env ? { env: raw.env } : {}),
        ...(raw.game ? { game: raw.game } : {}),
        ...(raw.says ? { says: raw.says } : {}),
        groundIndices,
        structureIndices,
        structureGlass: glass0.length,
        structureEdges,
        waterIndices,
        navIndices,
        groundTriangles: groundIndices.length / 3,
        structureTriangles: structureIndices.length / 3,
        waterTriangles: waterIndices.length / 3,
        sourceGroundTriangles: sourceGround,
        sourceStructureTriangles: sourceStructure,
        ...(raw.droppedVertices ? { dropped: { vertices: raw.droppedVertices, distance: raw.droppedDistance ?? 0 } } : {}),
        error: Math.max(ground.error, structure.error),
        bounds: raw.bounds,
        groundBand: heightBand(packed.vertices, groundIndices),
        parts,
        partRuns,
        partBounds,
        breakables,
        plants: raw.plants ?? null,
      },
      [
        ...new Set<Transferable>([
          ...buffersIn([raw.plants, partRuns, breakables, raw.says, raw.env, raw.droppedVertices]),
          ...partBuffers(parts),
          packed.vertices.buffer,
          ...(packed.colours ? [packed.colours.buffer] : []),
          ...(packed.uvs ? [packed.uvs.buffer] : []),
          ...(packed.uvTiles ? [packed.uvTiles.buffer] : []),
          ...(packed.uvTiles && packed.blend ? [packed.blend.buffer] : []),
          groundIndices.buffer,
          structureIndices.buffer,
          structureEdges.buffer,
          waterIndices.buffer,
          navIndices.buffer,
        ]),
      ],
    );
    const own = runToEnd(surfaceIndexSteps(forIndex));
    if (placedIndex && plants) runToEnd(placedShapeSteps(placedIndex, placedShapes));
    const index = indexToSend({ ...own, placed: placedIndex && plants && { index: placedIndex, plants } });
    post({ id, kind: 'index', index }, levelIndexBuffers(index));
  } catch (err) {
    post({ id, kind: 'error', message: errorMsg(err) });
  }
};

/** The shapes' vertices and indices once more, one that several share still shared. */
function copiesOf(shapes: (PlantShape | null)[]): (Pick<PlantShape, 'vertices' | 'indices'> | null)[] {
  const copies = new Map<PlantShape, Pick<PlantShape, 'vertices' | 'indices'>>();
  return shapes.map((s) => {
    if (s && !copies.has(s)) copies.set(s, { vertices: s.vertices.slice(), indices: s.indices.slice() });
    return s && copies.get(s)!;
  });
}

/** `a` with `b` behind it in one store of their own: the one they lie in already, or a new one. */
function laidTogether(a: Uint32Array, b: Uint32Array): Uint32Array {
  if (a.buffer === b.buffer && a.byteOffset === 0 && b.byteOffset === a.byteLength && a.byteLength + b.byteLength === a.buffer.byteLength) return new Uint32Array(a.buffer as ArrayBuffer);
  if (!b.length && a.byteLength === a.buffer.byteLength) return a;
  const out = new Uint32Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/**
 * Height range spanned by the vertices these indices address.
 *
 * Walked over the indices rather than the whole vertex buffer, because ground and
 * structures share one buffer and the answer wanted here is the ground's alone.
 * Stride is 6 floats: position then normal.
 */
function heightBand(vertices: Float32Array, indices: Uint32Array): { minY: number; maxY: number } {
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < indices.length; i++) {
    const y = vertices[indices[i] * 6 + 1];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return Number.isFinite(minY) ? { minY, maxY } : { minY: 0, maxY: 1 };
}
