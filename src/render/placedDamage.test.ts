/**
 * A replay's destruction on placed structures (`plantHides.ts`, `levelDamage.ts`): what is struck leaves the level as
 * drawn - its placement, or its triangles in every detail step of a cell - and stands on its own, as baked ones do.
 */
import { describe, expect, it } from 'vitest';
import { townLevel } from '../../tools/make-town-level.mjs';
import { copyPlants } from '../data/levelLibrary';
import { parseGlb } from '../data/modelParse';
import { turnedLevel } from '../state/levelFit';
import { parseLevelChanges } from '../world/levelChanges';
import type { ModelLevel } from './level';
import { LevelDamage } from './levelDamage';
import { placedSurfaceSteps } from './placedFlat.testkit';
import { onlyIndicesChanged, onlyTexturesChanged, sameIndexSets } from './levelIndices';
import { LEVEL_PLANT_EDGES, LEVEL_PLANT_INDICES, LEVEL_PLANT_TREES, NativePlants } from './native/nativePlants';
import { wholeMessage } from './native/wholeMessage';
import { hiddenEdges, hidePlants, PlantHides, sharedIndices } from './plantHides';
import { plantEdges, EDGE_SPAN, type PlantEdges } from './plantEdges';
import { plantShapes, PLANT_FLOATS, PLANT_X, type LevelPlants } from './plants';

const town = () => {
  const b = townLevel({ houses: 4, trees: 4, fences: 6, size: 200, ownLevel: false, breakables: true });
  return parseGlb(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer).plants!;
};
/** The same town with every placed structure an ordinary part of the level. */
const bakedTown = () => {
  const b = townLevel({ houses: 4, trees: 4, fences: 6, size: 200, ownLevel: false, breakables: true, baked: true });
  return parseGlb(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
};
const NONE = new Uint32Array(0);
const asLevel = (plants: LevelPlants): ModelLevel =>
  ({ kind: 'model', name: 'town', vertices: new Float32Array(0), indices: NONE, structureIndices: NONE, structureEdges: NONE, plants, triangles: 0, sourceTriangles: 0, bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 }, opacity: 1, desaturate: 0, brightness: 1, wireframe: false }) as ModelLevel;

const at = (p: LevelPlants, id: string) => p.breakables!.indexOf(id) + 1;
const hole = (t: number, part: string, p: number[]) => ({ t, kind: 'hole', part, p, r: 0.5 });
/** Files say x, -z, y. */
const match = (...parts: string[]) =>
  parseLevelChanges({ format: 'heat3d-level-changes', rounds: [{ round: 1, changes: parts.map((id) => hole(10, id, id === '3000' ? [21.5, 1.05, 1.5] : id === '3001' ? [21.5, -0.05, 1.5] : [30.5, -0.05, 1])) }] }, 'm')!;
const run = <T>(g: Generator<unknown, T, unknown>): T => {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
};
/** The world triangles of a level's structures that are not of no size, sorted. */
const triangles = (l: ModelLevel): string[] => {
  const s = run(placedSurfaceSteps(l));
  const out: string[] = [];
  const idx = s.structureIndices!;
  for (let i = 0; i < idx.length; i += 3) if (idx[i] !== idx[i + 1]) out.push([0, 1, 2].map((c) => [0, 1, 2].map((k) => s.vertices[idx[i + c] * 6 + k].toFixed(2)).join(' ')).join(', '));
  return out.sort();
};
const tileTriangles = (d: LevelDamage): string[] =>
  d.tiles.flatMap((t) => Array.from({ length: t.structureIndices.length / 3 }, (_, i) => [0, 1, 2].map((c) => [0, 1, 2].map((k) => t.vertices[t.structureIndices[i * 3 + c] * 6 + k].toFixed(2)).join(' ')).join(', '))).sort();

describe('the file says what of the placed structures breaks', () => {
  it('per placement, per vertex of a cell placed once, or by the name of a node placed once', () => {
    const p = town();
    expect(p.breakables).toEqual(['2000', '2001', '2002', '2003', '2004', '2005', '3000', '3001', '900']);
    const fence = p.kinds.findIndex((k) => k.name === 'fence');
    const trees = [...p.treePart!].map((q, i) => ({ q, i })).filter((t) => t.q > 0);
    // Six fences and the door, but two fences stand where two others do: each is there once, as in a baked level.
    expect(trees.length).toBe(5);
    for (let e = 0; e < p.entries; e++) for (let i = p.entryFirst[e]; i < p.entryFirst[e] + p.entryCount[e]; i++) expect(p.treePart![i] > 0).toBe([fence, p.kinds.findIndex((k) => k.name === 'door')].includes(p.entryKind[e]));
    const cell = p.kinds.find((k) => k.name === 'cell 0')!;
    for (const s of cell.lods) expect([...new Set(s.partOf)]).toEqual([at(p, '3000'), at(p, '3001')]);
  });

  it('kept through a turn and the library', async () => {
    const p = town();
    const place = (q: LevelPlants, id: string) => q.instances[[...q.treePart!].indexOf(at(q, id)) * PLANT_FLOATS + PLANT_X];
    const t = turnedLevel(asLevel(p), { turn: true, scale: 1 }).plants!;
    for (const id of ['2000', '2003', '900']) expect(place(t, id)).toBeCloseTo(place(p, id), 4);
    const c = structuredClone(await copyPlants(p, true, []));
    expect(c.treePart).toEqual(p.treePart);
    expect(c.breakables).toEqual(p.breakables);
    expect(c.kinds.map((k) => k.lods.map((s) => s.partOf ?? null))).toEqual(p.kinds.map((k) => k.lods.map((s) => s.partOf ?? null)));
  });
});

describe('a match on a level of placed structures', () => {
  it('the struck ones leave the level and stand on their own: together the level as it was', () => {
    const l = asLevel(town());
    const d = new LevelDamage();
    const c = match('3000', '900');
    while (d.update(l, c, 0, false));
    const drawn = d.drawn(l) as ModelLevel;
    expect(drawn).not.toBe(l);
    const rest = triangles(drawn);
    const own = tileTriangles(d);
    // One wall of the cell and the door: 12 triangles each.
    expect(own.length).toBe(24);
    expect([...rest, ...own].sort()).toEqual(triangles(l));
    // Its edges, each once: a box's 12 and a diagonal a side.
    expect(d.tiles.reduce((n, t) => n + t.structureEdges.length / 2, 0)).toBe(36);
    // Struck: a hole, back with the time.
    d.update(l, c, 11, false);
    expect(tileTriangles(d).length).toBeGreaterThan(24);
    expect(d.rims!.count).toBeGreaterThan(0);
    d.update(l, c, 9, false);
    expect(tileTriangles(d)).toEqual(own);
    // Another look: the renderer hides nothing anew.
    expect((d.drawn({ ...l, opacity: 0.5 }) as ModelLevel).plants).toBe(drawn.plants);
    // New tile places (surface maps read): the same parts hidden.
    expect((d.drawn({ ...l, plants: { ...l.plants!, tileRects: new Float32Array(4) } }) as ModelLevel).plants!.hidden).toBe(drawn.plants!.hidden);
    d.update(l, null, null, false);
    expect(d.drawn(l)).toBe(l);
  });

  it('goes to the renderer as a change of what is hidden, never as a new level', () => {
    const l = asLevel(town());
    const drawn = { ...l, plants: hidePlants(l.plants!, new Set([1])) };
    expect(onlyIndicesChanged(l, drawn)).toBe(true);
    expect(sameIndexSets(l, drawn)).toBe(true);
    expect(onlyTexturesChanged(l, drawn)).toBe(false);
    expect(onlyIndicesChanged(l, { ...drawn, plants: { ...drawn.plants, instances: drawn.plants.instances.slice() } })).toBe(false);
  });

  it('a level moved under it is taken apart anew', () => {
    const l = asLevel(town());
    const d = new LevelDamage();
    const c = match('900');
    while (d.update(l, c, 0, false));
    const t = turnedLevel(l, { turn: true, scale: 1 });
    expect(d.drawn(t)).toBe(t);
    while (d.update(t, c, 0, false));
    expect(triangles(d.drawn(t) as ModelLevel).length).toBe(triangles(t).length - 12);
  });
});

/** The card's copy of the buffers, as the backends keep it. */
function card(p: LevelPlants, e: PlantEdges) {
  const trees = p.instances.slice();
  const indices = plantShapes(p).indices.slice();
  const edges = e.indices.slice();
  return { trees, indices, edges, w: { tree: (i: number, r: Float32Array) => trees.set(r, i * PLANT_FLOATS), indices: (f: number, d: Uint32Array) => indices.set(d, f), edges: (f: number, d: Uint32Array) => edges.set(d, f) } };
}

describe('what the card holds', () => {
  it('follows: hidden parts of no size in every detail step, all else untouched, and whole again after', () => {
    const p = town();
    const e = plantEdges(p) as PlantEdges;
    const c = card(p, e);
    const whole = card(p, e);
    const h = new PlantHides();
    h.apply(p, e, c.w);
    expect(c.trees).toEqual(whole.trees);
    const one = hidePlants(p, new Set([at(p, '3000'), at(p, '2002')]));
    h.apply(one, e, c.w);
    const gone = [...p.treePart!].indexOf(at(p, '2002'));
    for (let i = 0; i < p.count; i++) expect([...c.trees.subarray(i * 12, i * 12 + 12)].every((v) => v === 0)).toBe(i === gone);
    const { spans, kindAt } = plantShapes(p);
    const cell = p.kinds.findIndex((k) => k.name === 'cell 0');
    p.kinds.forEach((k, i) =>
      k.lods.forEach((s, j) => {
        const first = spans[(kindAt[i] + j) * 3];
        const got = c.indices.subarray(first, first + s.indices.length);
        const was = whole.indices.subarray(first, first + s.indices.length);
        if (i !== cell) return expect(got).toEqual(was);
        expect(got.filter((v) => v === 0).length).toBe(s.indices.length / 2);
        expect(got.subarray(s.indices.length / 2)).toEqual(was.subarray(s.indices.length / 2));
        const [ef, en] = [e.spans[(kindAt[i] + j) * EDGE_SPAN], e.spans[(kindAt[i] + j) * EDGE_SPAN + 1]];
        expect(c.edges.subarray(ef, ef + en).filter((v) => v === 0).length).toBe(en / 2);
      }),
    );
    expect(sharedIndices(p, one.hidden!.runs[0], 3)).toEqual(whole.indices.slice(one.hidden!.runs[0], one.hidden!.runs[0] + 3));
    // The other match strikes the other wall: the first is back.
    h.apply(hidePlants(p, new Set([at(p, '3001')])), e, c.w);
    expect(c.trees).toEqual(whole.trees);
    const f = spans[kindAt[cell] * 3];
    expect(c.indices.subarray(f, f + 36)).toEqual(whole.indices.subarray(f, f + 36));
    expect(c.indices.subarray(f + 36, f + 72).every((v) => v === 0)).toBe(true);
    h.apply(p, e, c.w);
    expect([c.trees, c.indices, c.edges]).toEqual([whole.trees, whole.indices, whole.edges]);
  });

  it('edges built after a part was hidden hide it too', () => {
    const p = town();
    const e = plantEdges(p) as PlantEdges;
    const one = hidePlants(p, new Set([at(p, '3001')]));
    const c = card(p, e);
    const h = new PlantHides();
    h.apply(one, null, c.w);
    expect(c.edges).toEqual(e.indices);
    h.apply(one, e, c.w);
    const runs = hiddenEdges(one, e);
    expect(runs.length).toBeGreaterThan(0);
    for (let k = 0; k < runs.length; k += 2) expect(c.edges.subarray(runs[k], runs[k] + runs[k + 1]).every((v) => v === 0)).toBe(true);
  });

  it('the desktop viewport is told the same in messages', () => {
    const p = town();
    const e = plantEdges(p) as PlantEdges;
    const c = card(p, e);
    const kinds: number[] = [];
    const n = new NativePlants((m) => {
      const b = wholeMessage(m);
      const u = new Uint32Array(b.buffer);
      kinds.push(u[0]);
      if (u[0] === LEVEL_PLANT_TREES) c.trees.set(new Float32Array(b.buffer, 8), u[1] / 4);
      if (u[0] !== LEVEL_PLANT_INDICES) return;
      let from = 3 + u[2] * 2;
      for (let k = 0; k < u[2]; k++) {
        const [first, len] = [u[3 + k * 2], u[4 + k * 2]];
        (u[1] ? c.edges : c.indices).set(u.subarray(from, from + len), first);
        from += len;
      }
      expect(from).toBe(u.length);
    });
    n.setLevel(p);
    for (let i = 0; i < 3; i++) n.prepare();
    const want = card(p, e);
    const one = hidePlants(p, new Set([at(p, '3000'), at(p, '900')]));
    new PlantHides().apply(one, null, want.w);
    n.retile(one);
    n.prepare();
    expect([c.trees, c.indices]).toEqual([want.trees, want.indices]);
    n.retile(p);
    n.prepare();
    expect([c.trees, c.indices]).toEqual([p.instances, plantShapes(p).indices]);
    expect(kinds).not.toContain(LEVEL_PLANT_EDGES);
    const sent = kinds.length;
    n.prepare();
    expect(kinds.length).toBe(sent);
  });
});

it('the made-up town baked is the town placed, triangle for triangle', () => {
  const b = bakedTown();
  expect(b.plants!.firstStructure).toBe(b.plants!.kinds.length);
  const s = { ...asLevel(town()), plants: null, vertices: b.vertices, structureIndices: b.indices } as unknown as ModelLevel;
  const near = (l: string[]) => l.map((t) => t.split(', ').map((c) => c.split(' ').map((v) => Math.round(Number(v) * 10) / 10 || 0).join(' ')).sort().join(', ')).sort();
  expect(near(triangles(s))).toEqual(near(triangles(asLevel(town()))));
  expect(b.parts.map((p) => p.name).filter((n) => /breakable/.test(n)).length).toBe(9);
});
