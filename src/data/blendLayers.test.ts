import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BLEND_LAYER_VEC4, BLEND_MARK, BLEND_MASK, blendImageUvs, blendTable, chipCover, chipEdge, planAtlas, planTiling } from './atlas';
import { layerTint, parseGlb } from './modelParse';
import { compactGeometry } from './simplify';
import { slabPlan, slabVertices, spillMesh } from '../render/levelSlabs';
import { meshMessage } from '../render/native/levelMessages';
import { BOX_VS, MESH_FS, MESH_VS, PLANT_VS, TERRAIN_VS } from '../render/webgl2/shaders';
import { MESH_NATIVE_WGSL, MESH_WGSL } from '../render/webgpu/shaders';

/**
 * Painted ground (Dota's terrain): every vertex carries the share of its material's four layers, and the shaders
 * blend the layers per pixel by them, as the game does - not each triangle in the one layer that wins it, which drew
 * stair steps along the triangle grid.
 */

/** A glb of one painted quad: layer 0 (image 0) its own texture, layers 1 and 2 (images 1, 2) by the weights. */
function glbPainted(layers: unknown[] = [
  { slot: 0, texture: 0, uv: [1, 0, 0, 1, 0, 0] },
  { slot: 1, texture: 1, uv: [0.5, 0, 0, 0.5, 0.25, 0] },
  { slot: 2, texture: 2, uv: [0, -1, 1, 0, 0, 0] },
], name = 'ground:mod_0'): ArrayBuffer {
  // Ground lies flat; a structure (a wall) stands up.
  const positions = new Float32Array(name.startsWith('structure:') ? [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0] : [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1]);
  const uvs = new Float32Array([0, 0, 3, 0, 3, 3, 0, 3]);
  const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);
  const image = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
  // Corner 0 all layer 0, corner 1 half 0 and half 1, corner 2 all layer 2, corner 3 a quarter each.
  const weights = new Uint8Array([255, 0, 0, 0, 128, 127, 0, 0, 0, 0, 255, 0, 64, 64, 64, 63]);
  const parts: ArrayBufferView[] = [positions, uvs, indices, image, weights];
  let binLength = 0;
  const offsets: number[] = [];
  for (const p of parts) {
    binLength += (4 - (binLength % 4)) % 4;
    offsets.push(binLength);
    binLength += p.byteLength;
  }
  binLength += (4 - (binLength % 4)) % 4;
  const bin = new Uint8Array(binLength);
  parts.forEach((p, i) => bin.set(new Uint8Array(p.buffer, p.byteOffset, p.byteLength), offsets[i]));
  const json = JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name }],
    meshes: [{ name, primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1, _LAYER_WEIGHTS: 3 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, extras: { layers } }],
    textures: [0, 1, 2].map(() => ({ source: 0, sampler: 0 })).map((t, i) => ({ ...t, source: i })),
    samplers: [{}],
    images: [0, 1, 2].map(() => ({ bufferView: 3, mimeType: 'image/jpeg' })),
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: 4, type: 'VEC2' },
      { bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR' },
      { bufferView: 4, componentType: 5121, normalized: true, count: 4, type: 'VEC4' },
    ],
    bufferViews: parts.map((p, i) => ({ buffer: 0, byteOffset: offsets[i], byteLength: p.byteLength })),
    buffers: [{ byteLength: binLength }],
  });
  const jsonBytes = new TextEncoder().encode(json);
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + binLength;
  const out = new ArrayBuffer(total);
  const dv = new DataView(out);
  const bytes = new Uint8Array(out);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonBytes.length + jsonPad, true);
  dv.setUint32(16, 0x4e4f534a, true);
  bytes.set(jsonBytes, 20);
  for (let i = 0; i < jsonPad; i++) bytes[20 + jsonBytes.length + i] = 0x20;
  const binHeader = 20 + jsonBytes.length + jsonPad;
  dv.setUint32(binHeader, binLength, true);
  dv.setUint32(binHeader + 4, 0x004e4942, true);
  bytes.set(bin, binHeader + 8);
  return out;
}

const bytesOf = (w: number) => [w & 255, (w >>> 8) & 255, (w >>> 16) & 255, w >>> 24];

describe('painted ground: reading the layers', () => {
  it("reads a painted primitive's layers and each vertex's shares", () => {
    const mesh = parseGlb(glbPainted());
    expect(mesh.blendSets).toEqual([
      {
        layers: [
          { image: 0, slot: 0, uv: [1, 0, 0, 1, 0, 0] },
          { image: 1, slot: 1, uv: [0.5, 0, 0, 0.5, 0.25, 0] },
          { image: 2, slot: 2, uv: [0, -1, 1, 0, 0, 0] },
        ],
      },
    ]);
    expect(Array.from(mesh.blendOf!)).toEqual([0, 0, 0, 0]);
    expect(Array.from(mesh.blendWeights!, bytesOf)).toEqual([
      [255, 0, 0, 0],
      [128, 127, 0, 0],
      [0, 0, 255, 0],
      [64, 64, 64, 63],
    ]);
  });

  it("a wall's too: a structure's vertices carry their blend as the ground's do (the worker gives every vertex its set's tile)", () => {
    const mesh = parseGlb(glbPainted(undefined, 'structure:wall_0'));
    expect(mesh.parts.map((p) => p.name)).toEqual(['structure:wall_0']);
    expect(mesh.blendSets?.length).toBe(1);
    expect(Array.from(mesh.blendOf!)).toEqual([0, 0, 0, 0]);
    expect(Array.from(mesh.blendWeights!, bytesOf)[1]).toEqual([128, 127, 0, 0]);
  });

  it('leaves out a layer it cannot draw, and a primitive with none left blends nothing', () => {
    const some = parseGlb(glbPainted([{ slot: 0, texture: 0, uv: [1, 0, 0, 1, 0, 0] }, { slot: 1, texture: 9, uv: [1, 0, 0, 1, 0, 0] }, { slot: 5, texture: 1, uv: [1, 0, 0, 1, 0, 0] }, { slot: 2, texture: 2, uv: [1, 0] }]));
    expect(some.blendSets![0].layers.map((l) => l.image)).toEqual([0]);
    const none = parseGlb(glbPainted([{ slot: 0, color: [0.5, 0.5, 0.5], uv: [1, 0, 0, 1, 0, 0] }]));
    expect(none.blendOf ?? null).toBeNull();
    expect(none.blendWeights ?? null).toBeNull();
  });
});

describe('painted ground: a chip mask (plaster over brick)', () => {
  const two = (mask: Record<string, unknown>) => [
    { slot: 0, texture: 0, uv: [1, 0, 0, 1, 0, 0] },
    { slot: 1, texture: 1, uv: [1, 0, 0, 1, 0, 0] },
    mask,
  ];

  it('reads the mask entry as the mask of the layer it shapes; an older reader skipped it by its slot -1', () => {
    const mesh = parseGlb(glbPainted(two({ slot: -1, role: 'mask', shapes: 1, texture: 2, uv: [1, 0, 0, 1, 0, 0] })));
    expect(mesh.blendSets![0].layers).toEqual([
      { image: 0, slot: 0, uv: [1, 0, 0, 1, 0, 0] },
      { image: 1, slot: 1, uv: [1, 0, 0, 1, 0, 0] },
      { image: 2, slot: 1, uv: [1, 0, 0, 1, 0, 0], mask: true },
    ]);
    // A mask for a layer that is not there shapes nothing; an entry with slot -1 and no role is no layer.
    const orphan = parseGlb(glbPainted(two({ slot: -1, role: 'mask', shapes: 3, texture: 2, uv: [1, 0, 0, 1, 0, 0] })));
    expect(orphan.blendSets![0].layers.map((l) => l.image)).toEqual([0, 1]);
    const plain = parseGlb(glbPainted(two({ slot: -1, texture: 2, uv: [1, 0, 0, 1, 0, 0] })));
    expect(plain.blendSets![0].layers.map((l) => l.image)).toEqual([0, 1]);
  });

  it('marks the mask in the tile table (the kind after its slot)', () => {
    const rects = new Float32Array([0, 0, 0.5, 0.5, 0.5, 0, 0.5, 0.5, 0, 0.5, 0.5, 0.5]);
    const set = { layers: [{ image: 0, slot: 0, uv: [1, 0, 0, 1, 0, 0] }, { image: 1, slot: 1, uv: [1, 0, 0, 1, 0, 0] }, { image: 2, slot: 1, uv: [1, 0, 0, 1, 0, 0], mask: true }] };
    const { rects: out } = blendTable([set], (i) => i + 1, rects);
    const kind = (j: number) => out[(4 + j * BLEND_LAYER_VEC4 + 2) * 4 + 3];
    expect([kind(0), kind(1), kind(2)]).toEqual([0, 0, BLEND_MASK]);
    expect(out[(4 + 2 * BLEND_LAYER_VEC4 + 2) * 4 + 2]).toBe(1);
  });

  it('lets the brick through where the mask is darkest first, not as a ghost over the whole wall', () => {
    // No plaster share: brick everywhere. All plaster: the chips (mask under one half) brick, the rest plaster.
    for (const m of [0, 0.3, 0.7, 1]) expect(chipCover(m, 0)).toBe(0);
    expect(chipCover(0.2, 1)).toBe(0);
    expect(chipCover(0.8, 1)).toBe(1);
    expect(chipCover(1, 1)).toBe(1);
    // Part plaster: plain plaster (white mask) already covers, a chip still shows brick - each pixel one or the
    // other, not both mixed as the old crossfade drew it.
    expect(chipCover(1, 0.4)).toBe(1);
    expect(chipCover(0.3, 0.4)).toBe(0);
    // The more plaster, the more of the mask it covers.
    for (let k = 0; k < 10; k++) expect(chipEdge(k / 10)).toBeGreaterThan(chipEdge((k + 1) / 10));
  });

  it('every renderer computes the same cover as chipCover, and its surface maps skip the mask', () => {
    const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
    const smoothstep = (a: number, b: number, x: number) => {
      const t = clamp((x - a) / (b - a), 0, 1);
      return t * t * (3 - 2 * t);
    };
    const run = (src: string, head: RegExp) => {
      const at = src.search(head);
      expect(at).toBeGreaterThan(-1);
      const body = src.slice(src.indexOf('{', at) + 1, src.indexOf('\n}', at));
      const js = body.replace(/\b(let|float)\b/g, 'const');
      return new Function('mask', 'share', 'clamp', 'smoothstep', js) as (m: number, s: number, c: typeof clamp, ss: typeof smoothstep) => number;
    };
    const fns = [
      run(MESH_WGSL, /fn blendMaskCoverage\(/),
      run(MESH_NATIVE_WGSL, /fn blendMaskCoverage\(/),
      run(MESH_FS, /float blendMaskCoverage\(/),
    ];
    for (const f of fns) {
      for (const share of [0, 0.1, 0.25, 0.5, 0.75, 1]) {
        for (const m of [0, 0.2, 0.45, 0.5, 0.55, 0.8, 0.95, 1]) expect(f(m, share, clamp, smoothstep)).toBeCloseTo(chipCover(m, share), 5);
      }
    }
    for (const s of [MESH_WGSL, MESH_NATIVE_WGSL, MESH_FS]) {
      const colour = s.slice(s.indexOf('sampleAtlasBlend('));
      expect(colour.slice(0, colour.indexOf('\n}'))).toContain('blendMaskCoverage(mask, maskedW / (maskedW + total))');
      const surface = s.slice(s.indexOf('sampleSurfaceBlend('));
      expect(surface.slice(0, surface.indexOf('\n}'))).toMatch(/blendIsMask\(at\)/);
    }
  });
});

describe('painted ground: tinted layers (one picture in the many colours a game paints it)', () => {
  const two = (t0: unknown, t1: unknown) => [
    { slot: 0, texture: 0, uv: [1, 0, 0, 1, 0, 0], tint: t0 },
    { slot: 1, texture: 1, uv: [1, 0, 0, 1, 0, 0], tint: t1 },
    { slot: -1, role: 'mask', shapes: 1, texture: 2, uv: [1, 0, 0, 1, 0, 0], tint: [0, 0, 0] },
  ];

  it('reads each layer its tint, above 1 too; none where it changes nothing or is not three numbers, never on a mask', () => {
    const mesh = parseGlb(glbPainted(two([1.37, 0.5, 0], [1, 1, 1])));
    expect(mesh.blendSets![0].layers).toEqual([
      { image: 0, slot: 0, uv: [1, 0, 0, 1, 0, 0], tint: [1.37, 0.5, 0] },
      { image: 1, slot: 1, uv: [1, 0, 0, 1, 0, 0] },
      { image: 2, slot: 1, uv: [1, 0, 0, 1, 0, 0], mask: true },
    ]);
    expect(layerTint([0.2, 'x', 1])).toBeNull();
    expect(layerTint([2])).toBeNull();
    expect(layerTint(undefined)).toBeNull();
    expect(layerTint([-1, 0.5, 99])).toEqual([0, 0.5, 16]);
  });

  const rects = new Float32Array([0, 0, 0.5, 0.5, 0.5, 0, 0.5, 0.5, 0, 0.5, 0.5, 0.5]);
  const uv = [1, 0, 0, 1, 0, 0];
  const tinted = { layers: [{ image: 0, slot: 0, uv, tint: [1.37, 0.6, 0.2] }, { image: 1, slot: 1, uv }, { image: 2, slot: 1, uv, mask: true }] };
  const plain = { layers: [{ image: 0, slot: 0, uv }, { image: 1, slot: 1, uv }] };

  it('puts a tinted set its tints after its layers, the head pointing at them; an untinted set takes nothing more', () => {
    const { rects: out, setTile } = blendTable([plain, tinted], (i) => i + 1, rects);
    const head = (s: number) => Array.from(out.subarray((setTile[s] - 1) * 4, setTile[s] * 4));
    expect(head(0)[1]).toBe(0);
    expect(setTile[1] - setTile[0]).toBe(1 + 2 * BLEND_LAYER_VEC4);
    const h = head(1);
    expect(h[1]).toBe(h[0] + 3 * BLEND_LAYER_VEC4);
    const tint = (j: number) => Array.from(out.subarray((h[1] + j) * 4, (h[1] + j) * 4 + 3));
    expect(tint(0)[0]).toBeCloseTo(1.37, 5);
    expect(tint(0)[1]).toBeCloseTo(0.6, 5);
    expect(tint(1)).toEqual([1, 1, 1]);
    expect(tint(2)).toEqual([1, 1, 1]);
    expect(out.length).toBe(12 + 4 * (1 + 2 * BLEND_LAYER_VEC4) + 4 * (1 + 3 * BLEND_LAYER_VEC4 + 3));
  });

  it('every renderer multiplies each colour layer by the same tint, unclamped, and reads nothing for an untinted set', () => {
    const { rects: out, setTile } = blendTable([plain, tinted], (i) => i + 1, rects);
    const run = (src: string, head: RegExp) => {
      const at = src.search(head);
      expect(at).toBeGreaterThan(-1);
      const body = src
        .slice(src.indexOf('{', at) + 1, src.indexOf('\n}', at))
        .replace(/vec3(<f32>)?\(1\.0\)/g, '[1, 1, 1]')
        .replace(/\b(u32|int)\(/g, 'Math.floor(')
        .replace(/(tiles\[|tableAt\()(.*?)(\]|\))\.xyz/g, 'T($2)')
        .replace(/if \((.*?)\) (return [^;]*;|\{ return [^;]*; \})/g, 'if ($1) { $2 }');
      return new Function('head', 'j', 'T', body) as (h: { y: number }, j: number, T: (i: number) => number[]) => number[];
    };
    let reads = 0;
    const T = (i: number) => {
      reads++;
      return Array.from(out.subarray(i * 4, i * 4 + 3));
    };
    for (const f of [run(MESH_WGSL, /fn blendTint\(/), run(MESH_NATIVE_WGSL, /fn blendTint\(/), run(MESH_FS, /vec3 blendTint\(/)]) {
      const h = { y: out[(setTile[1] - 1) * 4 + 1] };
      expect(f(h, 0, T)[0]).toBeCloseTo(1.37, 5);
      expect(f(h, 1, T)).toEqual([1, 1, 1]);
      reads = 0;
      expect(f({ y: out[(setTile[0] - 1) * 4 + 1] }, 1, T)).toEqual([1, 1, 1]);
      expect(reads).toBe(0);
    }
    for (const s of [MESH_WGSL, MESH_NATIVE_WGSL]) {
      const colour = s.slice(s.indexOf('fn sampleAtlasBlend('));
      const body = colour.slice(0, colour.indexOf('\n}'));
      // Every colour sample is tinted (the mask is sampled bare); the fallback to the first layer too.
      expect(body.match(/blendTinted\(/g)!.length).toBe(2);
      const first = s.slice(s.indexOf('fn sampleAtlas('));
      expect(first.slice(0, first.indexOf('\n}'))).toContain('blendTinted(');
    }
    const layer = MESH_FS.slice(MESH_FS.indexOf('vec4 sampleBlendLayer('));
    expect(layer.slice(0, layer.indexOf('\n}'))).toContain('s.rgb * blendTint(head, j)');
  });
});

describe('painted ground: the tile table', () => {
  const rects = new Float32Array([0, 0, 0.5, 0.5, 0.5, 0, 0.5, 0.5, 0, 0.5, 0.5, -0.5]);
  const sets = [
    {
      layers: [
        { image: 4, slot: 0, uv: [1, 0, 0, 1, 0, 0] },
        { image: 7, slot: 2, uv: [2, 0, 0, 2, 0.5, 0.25] },
        { image: 9, slot: 3, uv: [1, 0, 0, 1, 0, 0] },
      ],
    },
    { layers: [{ image: 9, slot: 0, uv: [1, 0, 0, 1, 0, 0] }] },
  ];
  const tileOf = (img: number) => ({ 4: 2, 7: 3 })[img] ?? 0;

  it('appends each set as a head and its layers: rectangle, UV map, slot', () => {
    const { rects: out, setTile } = blendTable(sets, tileOf, rects);
    // The tiles stay where they were.
    expect(Array.from(out.subarray(0, 12))).toEqual(Array.from(rects));
    // Set 0: its head is entry 3 (tile number 4); the layer whose image has no tile is left out.
    expect(setTile[0]).toBe(4);
    const head = Array.from(out.subarray(12, 16));
    expect(head).toEqual([4, 0, BLEND_MARK + 2, 0]);
    const layer = (j: number) => Array.from(out.subarray((head[0] + j * BLEND_LAYER_VEC4) * 4, (head[0] + (j + 1) * BLEND_LAYER_VEC4) * 4));
    expect(layer(0)).toEqual([0.5, 0, 0.5, 0.5, 1, 0, 0, 1, 0, 0, 0, 0]);
    expect(layer(1)).toEqual([0, 0.5, 0.5, -0.5, 2, 0, 0, 2, 0.5, 0.25, 2, 0]);
    // Set 1 has no layer with a tile: none.
    expect(setTile[1]).toBe(0);
    expect(out.length).toBe(12 + 4 + 2 * BLEND_LAYER_VEC4 * 4);
  });

  it('gives every layer image its own repeating tile, also one that wins no triangle', () => {
    const extra = blendImageUvs(sets);
    expect(Array.from(extra.imageOf)).toEqual([4, 4, 7, 7, 9, 9]);
    const images = Array.from({ length: 10 }, () => ({}));
    const plan = planAtlas(images.map((_, i) => ([4, 7, 9].includes(i) ? { width: 64, height: 64 } : null)));
    const tiling = planTiling(extra.uvs, extra.imageOf, images, plan);
    for (const img of [4, 7, 9]) {
      expect(tiling.tileOf[img]).toBeGreaterThan(0);
      expect(tiling.axes[img]).toBe(3);
    }
  });
});

describe('painted ground: the weights ride with their vertices', () => {
  it('through compaction', () => {
    const vertices = new Float32Array(4 * 6).map((_, i) => i);
    const out = compactGeometry(vertices, new Uint32Array([3, 1, 3]), null, null, null, new Uint32Array([10, 11, 12, 13]));
    expect(Array.from(out.blend!)).toEqual([13, 11]);
    expect(compactGeometry(vertices, new Uint32Array([0, 1, 2])).blend).toBeNull();
  });

  it("through a big level's slabs and its spill", () => {
    const n = 10;
    const src = {
      vertices: new Float32Array(n * 6),
      colours: null,
      uvs: new Float32Array(n * 2),
      uvTiles: new Uint16Array(n).fill(1),
      tileRects: new Float32Array(4),
      uvBlend: Uint32Array.from({ length: n }, (_, v) => v * 3),
      indices: new Uint32Array([0, 1, 9]),
      structureIndices: new Uint32Array(0),
      structureEdges: new Uint32Array(0),
      waterIndices: new Uint32Array(0),
    };
    const plan = slabPlan(src, 24 * 4)!;
    expect(plan.count).toBeGreaterThan(1);
    const slab = slabVertices(src, plan, 1);
    expect(Array.from(slab.uvBlend!)).toEqual(Array.from(src.uvBlend.subarray(plan.slabVerts, 2 * plan.slabVerts)));
    const gen = spillMesh(src, plan, { ground: new Uint32Array([0, 1, 9]), structure: new Uint32Array(0), edges: new Uint32Array(0), water: new Uint32Array(0) } as never);
    let r = gen.next();
    while (!r.done) r = gen.next();
    expect(Array.from(r.value!.uvBlend!)).toEqual([0, 3, 27]);
  });

  it('to the native viewport: flagged in the head, a word a vertex after the tile table', () => {
    const m = {
      vertices: new Float32Array(3 * 6),
      uvs: new Float32Array(6),
      uvTiles: new Uint32Array([1, 1, 1]),
      tileRects: new Float32Array([0, 0, 1, 1]),
      uvBlend: new Uint32Array([0xff, 0xff00, 0xff0000]),
      indices: new Uint32Array([0, 1, 2]),
    };
    const parts = meshMessage(0, m);
    const all = new Uint8Array(parts.reduce((a, p) => a + p.byteLength, 0));
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.byteLength;
    }
    const w = new Uint32Array(all.buffer);
    expect(w[8]).toBe(3);
    // Head (18 words), vertices, UVs, tiles, the table, then the weights.
    const start = 18 + 18 + 6 + 3 + 4;
    expect(Array.from(w.subarray(start, start + 3))).toEqual([0xff, 0xff00, 0xff0000]);
    expect(words(meshMessage(0, { ...m, uvBlend: null }))[8]).toBe(1);
  });
});

function words(parts: Uint8Array[]): Uint32Array {
  const all = new Uint8Array(parts.reduce((a, p) => a + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.byteLength;
  }
  return new Uint32Array(all.buffer);
}

describe('painted ground: the shaders', () => {
  it('blend the layers by the weights in the level mesh shader of every renderer', () => {
    for (const wgsl of [MESH_WGSL, MESH_NATIVE_WGSL]) {
      const fs = wgsl.slice(wgsl.indexOf('fn fsMesh'));
      expect(fs).toContain('let sampled = sampleAtlasBlend(in.uv, in.tile, in.weights);');
      expect(fs).toContain('sampleSurfaceBlend(in.uv, in.tile, in.weights, duv1, duv2)');
      expect(wgsl).toContain('@location(5) weights : vec4<f32>');
      expect(wgsl).toContain(`const BLEND_MARK : f32 = ${BLEND_MARK.toFixed(1)};`);
    }
    expect(MESH_FS).toContain('vec4 sampled = sampleAtlasBlend(uAtlas, vUv, vTile, vBlend);');
    expect(MESH_FS).toContain('surf = sampleSurfaceBlend(vUv, vTile, vBlend, duv1, duv2);');
    expect(MESH_VS).toContain('layout(location = 5) in vec4 aBlend;');
    expect(MESH_VS).toContain('vBlend = aBlend;');
  });

  it('give every WebGL2 vertex stage drawn with the mesh fragment stage its weights, or the link fails', () => {
    for (const vs of [MESH_VS, TERRAIN_VS, BOX_VS, PLANT_VS]) {
      expect(vs).toContain('out vec4 vBlend;');
      expect(vs).toMatch(/vBlend = (aBlend|vec4\(0\.0\));/);
    }
  });

  it('fall back to the first layer when a vertex has no weight at all', () => {
    for (const s of [MESH_WGSL, MESH_FS]) {
      const fn = s.slice(s.indexOf('sampleAtlasBlend('));
      expect(fn).toMatch(/if \(total <= 0\.0\)/);
    }
  });

  it('the plain atlas group (tiled terrain, boxes) binds the stand-in tile table its blending shaders read', () => {
    // Every fragment stage that samples the atlas reads the tile table now (a blend set lives there), so a group
    // without binding 2 no longer matches the pipeline's layout (the native viewport failed so on lavapipe).
    expect(MESH_WGSL).toMatch(/fn sampleAtlas\([^]*?tiles\[/);
    const src = readFileSync(resolve(__dirname, '../render/webgpu/renderer.ts'), 'utf8').replace(/\r\n/g, '\n');
    const at = src.indexOf('private plainAtlasGroup(');
    const body = src.slice(at, src.indexOf('\n  }\n', at));
    expect(body).toContain('{ binding: 2, resource: { buffer: this.tilePlaceholder! } }');
  });
});
