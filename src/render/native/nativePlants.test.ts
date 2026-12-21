import { describe, expect, it } from 'vitest';
import { PLANT_FLOATS, PLANT_UPLOAD_BYTES, buildPlants, plantPlacement, plantShapes, type PlantKind, type PlantShape } from '../plants';
import { LEVEL_PLANTS, LEVEL_PLANT_TREES, NativePlants, plantsMessage } from './nativePlants';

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
    const m = plantsMessage(p);
    const u = new Uint32Array(m.buffer);
    expect(Array.from(u.subarray(0, 7))).toEqual([LEVEL_PLANTS, 4, 2, s.vertices.length, s.colours.length, s.indices.length, 10 * PLANT_FLOATS]);
    expect(Array.from(u.subarray(7, 15))).toEqual(Array.from(s.spans));
    expect(Array.from(u.subarray(15, 17))).toEqual(Array.from(s.kindAt));
    expect(m.byteLength).toBe((17 + s.vertices.length + s.colours.length + s.indices.length) * 4);
    // None: the empty message that lets them go.
    expect(Array.from(new Uint32Array(plantsMessage(null).buffer))).toEqual([LEVEL_PLANTS, 0, 0, 0, 0, 0, 0]);
  });

  it('sends the trees a slice a frame, then nothing; a new level sends again', () => {
    const sent: Uint8Array[] = [];
    const n = new NativePlants((b) => sent.push(b));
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
