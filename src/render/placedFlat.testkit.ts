/**
 * The placed structures written out into one flat surface, as clicks and wall checks met them until 2026-12-31
 * (`placedPick.ts` has why not any more): what the tests hold the placements against.
 */
import type { ModelLevel } from './level';
import { partOfCorners, placedCorner, placedOnce } from './plantHides';
import { PLANT_FLOATS, plantStructures } from './plants';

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
