import { describe, expect, it } from 'vitest';
import { PLANT_FLOATS, PLANT_SPAN, PLANT_UPLOAD_BYTES, buildPlants, plantPlacement, plantShapes, type PlantKind, type PlantShape } from '../plants';
import type { MadeBytes } from './messageParts';
import { wholeMessage } from './wholeMessage';
import { LEVEL_PLANTS, LEVEL_PLANT_TREES, NativePlants, PLANTS_HEAD, plantsMessage } from './nativePlants';

function shape(h: number): PlantShape {
  const p = [
    [-1, 0, -1],
    [1, 0, -1],
    [0, h, 1],
  ];
  return { vertices: new Float32Array(p.flatMap((v) => [...v, 0, 1, 0])), colours: new Float32Array(9).fill(0.5), indices: new Uint32Array([0, 1, 2]) };
}

function plants(count: number) {
  const kinds: PlantKind[] = [
    { name: 'a', height: 4, lods: [shape(4), shape(3)], lodDistances: [50] },
    { name: 'b', height: 2, lods: [shape(2), shape(1)] },
  ];
  const trees = new Float32Array(count * PLANT_FLOATS);
  const kindOf = new Uint16Array(count);
  for (let i = 0; i < count; i++) {
    plantPlacement(trees, i * PLANT_FLOATS, i, 0, 0, 1, 0);
    kindOf[i] = i % 2;
  }
  return buildPlants(kinds, trees, kindOf);
}

describe('native plants', () => {
  it('LEVEL_PLANTS carries the shapes as the viewport reads them', () => {
    const p = plants(10);
    const s = plantShapes(p);
    const m = wholeMessage(plantsMessage(p));
    const u = new Uint32Array(m.buffer);
    expect(PLANTS_HEAD).toBe(11);
    // No textures: no UVs, tiles or tile rectangles; no kind drawn as a structure (the first is past the kinds).
    expect(Array.from(u.subarray(0, PLANTS_HEAD))).toEqual([LEVEL_PLANTS, 4, 2, s.vertices.length, s.colours.length, s.indices.length, 10 * PLANT_FLOATS, 0, 0, 0, 2]);
    expect(Array.from(u.subarray(PLANTS_HEAD, PLANTS_HEAD + 4 * PLANT_SPAN))).toEqual(Array.from(s.spans));
    expect(Array.from(u.subarray(PLANTS_HEAD + 12, PLANTS_HEAD + 14))).toEqual(Array.from(s.kindAt));
    expect(m.byteLength).toBe((PLANTS_HEAD + 14 + s.vertices.length + s.colours.length + s.indices.length) * 4);
    expect(Array.from(u.subarray(-s.indices.length))).toEqual(Array.from(s.indices));
    // None: the empty message that lets them go.
    expect(Array.from(new Uint32Array(wholeMessage(plantsMessage(null)).buffer))).toEqual([LEVEL_PLANTS, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('a textured structure kind: its UVs, tiles and the tile table go along', () => {
    const tex = { ...shape(3), uvs: new Float32Array([0, 0, 1, 0, 0.5, 1]), tiles: new Uint16Array([1, 1, 1]), glass: 0 };
    const trees = new Float32Array(4 * PLANT_FLOATS);
    for (let i = 0; i < 4; i++) plantPlacement(trees, i * PLANT_FLOATS, i, 0, 0, 1, 0);
    const p = buildPlants([{ name: 'house', height: 3, lods: [tex], structure: true }, { name: 'tree', height: 3, lods: [shape(3)] }], trees, new Uint16Array([0, 1, 0, 1]));
    p.tileRects = new Float32Array([0, 0, 1, 1, 0.5, 0.5, 0.25, 0.25]);
    const s = plantShapes(p);
    const u = new Uint32Array(wholeMessage(plantsMessage(p)).buffer);
    const f = new Float32Array(u.buffer);
    // Two kinds, the tree's first; 3 + 3 corners: 12 UV numbers, 6 tiles, 8 rectangle numbers; structures from kind 1.
    expect(Array.from(u.subarray(7, PLANTS_HEAD))).toEqual([12, 6, 8, 1]);
    const uvAt = PLANTS_HEAD + 2 * PLANT_SPAN + 2 + s.vertices.length + s.colours.length;
    expect(Array.from(f.subarray(uvAt, uvAt + 12))).toEqual([-1, -1, -1, -1, -1, -1, 0, 0, 1, 0, 0.5, 1]);
    expect(Array.from(u.subarray(uvAt + 12, uvAt + 18))).toEqual([0, 0, 0, 1, 1, 1]);
    expect(Array.from(f.subarray(uvAt + 18, uvAt + 26))).toEqual(Array.from(p.tileRects));
    expect(u.length).toBe(uvAt + 26 + s.indices.length);
    // Tiles and the UVs of a shape without any are made as they are copied, in any range: made first, 134 ms on a big level.
    const made = plantsMessage(p).filter((x): x is MadeBytes => !(x instanceof Uint8Array) && !(x instanceof Blob));
    expect(made.length).toBeGreaterThanOrEqual(3);
    for (const x of made) {
      const all = x.part(0, x.byteLength);
      expect(all.length).toBe(x.byteLength);
      for (const [from, n] of [[0, 4], [3, 6], [5, x.byteLength - 5]]) expect(Array.from(x.part(from, n))).toEqual(Array.from(all.subarray(from, from + n)));
    }
  });

  it('sends the trees a slice a frame, then nothing; a new level sends again', () => {
    const sent: Uint8Array[] = [];
    const n = new NativePlants((b) => sent.push(wholeMessage(b)));
    const p = plants(Math.ceil(PLANT_UPLOAD_BYTES / (PLANT_FLOATS * 4)) + 5);
    n.setLevel(p);
    n.prepare();
    expect(new Uint32Array(sent[0].buffer)[0]).toBe(LEVEL_PLANTS);
    expect(Array.from(new Uint32Array(sent[1].buffer, 0, 2))).toEqual([LEVEL_PLANT_TREES, 0]);
    expect(n.pending).toBe(true);
    n.prepare();
    expect(Array.from(new Uint32Array(sent[2].buffer, 0, 2))).toEqual([LEVEL_PLANT_TREES, PLANT_UPLOAD_BYTES]);
    expect(sent[1].byteLength - 8 + sent[2].byteLength - 8).toBe(p.instances.byteLength);
    expect(n.pending).toBe(false);
    n.prepare();
    expect(sent.length).toBe(3);
    // A level without plants: nothing more (LEVEL_NONE before it already let them go); the same level again
    // (after another LEVEL_NONE) sends its shapes again.
    n.setLevel(null);
    n.prepare();
    expect(sent.length).toBe(3);
    n.setLevel(p);
    n.prepare();
    expect(new Uint32Array(sent[3].buffer)[0]).toBe(LEVEL_PLANTS);
  });
});
