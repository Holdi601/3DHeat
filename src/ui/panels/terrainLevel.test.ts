import { describe, expect, it } from 'vitest';
import { byPlace, parseGlb } from '../../data/modelParse';
import { beyondReach, objectReach, slabBounds, slabPlan } from '../../render/levelSlabs';
import type { LoadedModel } from '../../data/modelLoader';
import type { ModelLevel } from '../../render/level';
import { blobReader } from '../../world/terrainFormat';
import type { TerrainStream } from '../../world/terrainStream';
import { glbHasObjectMeshes, withTerrainObjects } from './terrainLevel';

/**
 * A made-up level .glb as the Arma 3 maps tool writes it since 0.9.0: a ground,
 * water and road node, and one shared model placed twice (`structure:*` nodes
 * with their matrices); `objects` is its `asset.extras.objects`.
 */
function levelGlb(objects: string | null): ArrayBuffer {
  const quad = new Float32Array([0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1]);
  const box = new Float32Array([0, 0, 0, 1, 0, 0, 1, 2, 0, 0, 2, 0]);
  const idx = new Uint16Array([0, 1, 2, 0, 2, 3]);
  const parts: ArrayBufferView[] = [quad, box, idx];
  const offsets: number[] = [];
  let n = 0;
  for (const p of parts) {
    n += (4 - (n % 4)) % 4;
    offsets.push(n);
    n += p.byteLength;
  }
  n += (4 - (n % 4)) % 4;
  const bin = new Uint8Array(n);
  parts.forEach((p, i) => bin.set(new Uint8Array(p.buffer, p.byteOffset, p.byteLength), offsets[i]));
  const at = (x: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 3, z, 1];
  const json = JSON.stringify({
    asset: { version: '2.0', extras: { game: 'arma3', ...(objects ? { objects } : {}) } },
    scene: 0,
    scenes: [{ nodes: [0, 1, 2, 3, 4] }],
    nodes: [
      { name: 'ground:W', mesh: 0 },
      { name: 'water:W', mesh: 0 },
      { name: 'road:W', mesh: 0 },
      { name: 'structure:house', mesh: 1, matrix: at(100, -200) },
      { name: 'structure:house', mesh: 1, matrix: at(300, -400) },
    ],
    meshes: [
      { primitives: [{ attributes: { POSITION: 0 }, indices: 2 }] },
      { primitives: [{ attributes: { POSITION: 1 }, indices: 2 }] },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [0, 0, 0], max: [1, 0, 1] },
      { bufferView: 1, componentType: 5126, count: 4, type: 'VEC3', min: [0, 0, 0], max: [1, 2, 0] },
      { bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR' },
    ],
    bufferViews: parts.map((p, i) => ({ buffer: 0, byteOffset: offsets[i], byteLength: p.byteLength })),
    buffers: [{ byteLength: n }],
  });
  const jsonBytes = new TextEncoder().encode(json + ' '.repeat((4 - (json.length % 4)) % 4));
  const total = 12 + 8 + jsonBytes.length + 8 + bin.length;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonBytes.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  dv.setUint32(20 + jsonBytes.length, bin.length, true);
  dv.setUint32(24 + jsonBytes.length, 0x004e4942, true);
  out.set(bin, 28 + jsonBytes.length);
  return out.buffer;
}

describe('a tiled terrain level with its placed objects as their own models', () => {
  it('knows a .glb that carries its objects as meshes from its first bytes', async () => {
    expect(await glbHasObjectMeshes(blobReader(new Blob([levelGlb('meshes')])))).toBe(true);
    expect(await glbHasObjectMeshes(blobReader(new Blob([levelGlb(null)])))).toBe(false);
    expect(await glbHasObjectMeshes(blobReader(new Blob([levelGlb('boxes')])))).toBe(false);
    expect(await glbHasObjectMeshes(blobReader(new Blob([new Uint8Array(8)])))).toBe(false);
  });

  it('reads only the structure nodes, each placement at its matrix', () => {
    const all = parseGlb(levelGlb('meshes'));
    expect(all.parts.map((p) => p.name)).toEqual(expect.arrayContaining(['ground:W', 'water:W', 'road:W']));
    const raw = parseGlb(levelGlb('meshes'), { only: 'structures' });
    expect(raw.parts.map((p) => p.name)).toEqual(['structure:house', 'structure:house']);
    expect(raw.bounds.minX).toBeCloseTo(100);
    expect(raw.bounds.maxX).toBeCloseTo(301);
    expect(raw.bounds.minY).toBeCloseTo(3);
    expect(raw.bounds.maxY).toBeCloseTo(5);
    expect(raw.bounds.minZ).toBeCloseTo(-400);
    expect(raw.bounds.maxZ).toBeCloseTo(-200);
  });

  it('draws the objects over the tiled ground and turns the boxes off', () => {
    const stream = { showObjects: true } as unknown as TerrainStream;
    const empty = new Uint32Array(0);
    const level = {
      kind: 'model',
      name: 'W',
      terrain: stream,
      vertices: new Float32Array(0),
      indices: empty,
      structureIndices: empty,
      waterIndices: empty,
      showTexture: true,
      opacity: 0.6,
      brightness: 0.8,
      groundWireOpacity: 0,
      structureOpacity: 0.35,
      bounds: { minX: 0, minY: -50, minZ: -1000, maxX: 1000, maxY: 400, maxZ: 0 },
    } as unknown as ModelLevel;
    const vertices = new Float32Array(8 * 6);
    const objects: LoadedModel = {
      vertices,
      colours: null,
      uvs: null,
      atlas: null,
      indices: empty,
      structureIndices: new Uint32Array([0, 1, 2, 4, 5, 6]),
      structureEdges: empty,
      waterIndices: empty,
      triangles: 0,
      structureTriangles: 2,
      waterTriangles: 0,
      sourceTriangles: 0,
      sourceStructureTriangles: 2,
      error: 0,
      partNames: ['structure:house', 'structure:house'],
      partClasses: ['structure', 'structure'],
      partReasons: ['', ''],
      bounds: { minX: 100, minY: 3, minZ: -400, maxX: 301, maxY: 500, maxZ: -200 },
      groundBand: { minY: 0, maxY: 1 },
    };
    const next = withTerrainObjects(level, objects)!;
    expect(next).not.toBeNull();
    expect(next.terrain).toBe(stream);
    expect(stream.showObjects).toBe(false);
    expect(next.cullStructures).toBe(true);
    expect(next.vertices).toBe(vertices);
    expect(next.structureIndices).toBe(objects.structureIndices);
    expect(next.structureTriangles).toBe(2);
    expect(next.indices.length).toBe(0);
    // The ground's look as it was.
    expect(next.opacity).toBe(0.6);
    expect(next.brightness).toBe(0.8);
    expect(next.showTexture).toBe(true);
    expect(next.bounds.maxY).toBe(500);
    expect(next.bounds.minX).toBe(0);
  });

  it('keeps the boxes when the file has no objects', () => {
    const stream = { showObjects: true } as unknown as TerrainStream;
    const level = { kind: 'model', name: 'W', terrain: stream } as unknown as ModelLevel;
    expect(withTerrainObjects(level, { structureTriangles: 0 } as LoadedModel)).toBeNull();
    expect(stream.showObjects).toBe(true);
  });
});

describe('placed objects drawn by patch of the map', () => {
  it('orders nodes by place, near ones together', () => {
    const at = (x: number, z: number) => ({ matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, z, 1] });
    // Two far apart, interleaved in the file.
    const nodes = [at(10, -10), at(5000, -5000), at(20, -30), at(5010, -5020), { translation: [15, 0, -20] }];
    const order = byPlace([0, 1, 2, 3, 4], nodes);
    const near = new Set([0, 2, 4]);
    // The near ones form one run, the far ones another.
    const runs = order.map((r) => near.has(r)).filter((v, i, a) => i === 0 || v !== a[i - 1]).length;
    expect(runs).toBe(2);
    expect([...order].sort()).toEqual([0, 1, 2, 3, 4]);
  });

  it('gives each slab its box and leaves out the ones out of reach', () => {
    // Four vertices (position + normal), two slabs of two.
    const vertices = new Float32Array([0, 0, 0, 0, 1, 0, 10, 5, -10, 0, 1, 0, 4000, 0, -4000, 0, 1, 0, 4100, 20, -4100, 0, 1, 0]);
    const src = { vertices, colours: null, uvs: null, indices: new Uint32Array(0), structureIndices: new Uint32Array([0, 1, 1, 2, 3, 3]), structureEdges: new Uint32Array(0), waterIndices: new Uint32Array(0) };
    const plan = slabPlan(src, 48)!;
    expect(plan.count).toBe(2);
    const a = slabBounds(vertices, plan, 0);
    const b = slabBounds(vertices, plan, 1);
    expect(a).toEqual({ minX: 0, minY: 0, minZ: -10, maxX: 10, maxY: 5, maxZ: 0 });
    expect(b).toEqual({ minX: 4000, minY: 0, minZ: -4100, maxX: 4100, maxY: 20, maxZ: -4000 });
    const cam = [100, 50, -100];
    const reach = objectReach(50);
    expect(reach).toBe(2500);
    expect(beyondReach(a, cam, reach)).toBe(false);
    expect(beyondReach(b, cam, reach)).toBe(true);
    // Higher up, further: 3 km up sees 6 km.
    expect(objectReach(3000)).toBe(6000);
    expect(beyondReach(b, [3000, 3000, -3000], objectReach(3000))).toBe(false);
    expect(beyondReach(b, [3000, 3000, -3000], objectReach(50))).toBe(true);
    expect(objectReach(Number.NaN)).toBe(2500);
  });
});
