import { describe, expect, it } from 'vitest';
import { figureFromModelGlb, NO_MATERIAL, type ModelFigure } from './modelpack';
import { halfBits, halfValue, imageSize, MAX_VARIANTS, modelVariants, readFloats, toSrgb, type ModelMaterial } from './modelSkin';
import { lookSkin, packSkinUv, SKIN_CELL_MAX, SKIN_GUTTER, SKIN_MAX_SIDE, SKIN_MAX_SIDE_APP, skinBytes, skinLayout, skinLimitsFor, unpackSkinUv } from './skinLayout';
import { decodePackFigure, encodePackFigure, lodCounts, lodWords } from './figurepackBin';
import { buildMeshFigure, decodeSkin, type MeshFigureData } from './meshfig';
import { meshOf, SKIN_AT } from './instances';
import { PAINT_WASH, TINT_CUT, TINT_TEAM, TINT_WASH, tintOf, tintWord, washed } from './tint';
import { clearTexels, fillGutter, halve, surfaceCell, tintCell } from './skinWorker';
import { figureGlslFs, figureGlslVs, figureWgsl } from '../render/figureShaders';

/** The first bytes of a PNG `w` x `h` (its signature and header: all `imageSize` reads). */
function png(w: number, h: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const dv = new DataView(b.buffer);
  dv.setUint32(16, w);
  dv.setUint32(20, h);
  b.set([8, 6, 0, 0, 0], 24);
  return b;
}

/** The first bytes of a JPEG `w` x `h`: an APP0 segment, then the frame's start. */
function jpeg(w: number, h: number): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...new Array(14).fill(0), 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
}

/** A box's 8 corners and 12 triangles. */
function box(lo: number[], hi: number[]): { p: Float32Array; i: Uint16Array } {
  const p = new Float32Array(24);
  for (let c = 0; c < 8; c++) for (let a = 0; a < 3; a++) p[c * 3 + a] = c & (1 << a) ? hi[a] : lo[a];
  const i = new Uint16Array([0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3]);
  return { p, i };
}

/** A glb from its JSON (bufferViews and buffers filled in here) and its views' bytes. */
function glb(json: Record<string, unknown>, views: Uint8Array[], strides: Record<number, number> = {}): Uint8Array {
  let size = 0;
  const bufferViews = views.map((b, k) => {
    const v = { buffer: 0, byteOffset: size, byteLength: b.length, ...(strides[k] ? { byteStride: strides[k] } : {}) };
    size += (b.length + 3) & ~3;
    return v;
  });
  const bin = new Uint8Array(size);
  views.forEach((b, k) => bin.set(b, bufferViews[k].byteOffset));
  let js = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' }, ...json, bufferViews, buffers: [{ byteLength: size }] }));
  if (js.length & 3) js = new Uint8Array([...js, ...new Array(4 - (js.length & 3)).fill(32)]);
  const out = new Uint8Array(28 + js.length + bin.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.length, true);
  dv.setUint32(12, js.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(js, 20);
  dv.setUint32(20 + js.length, bin.length, true);
  dv.setUint32(24 + js.length, 0x004e4942, true);
  out.set(bin, 28 + js.length);
  return out;
}

const bytes = (a: ArrayBufferView) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

/**
 * A synthetic textured unit: a hull of two primitives (a painted box with an image and texture coordinates; a glass
 * box with vertex colours, as normalized bytes interleaved with padding) and a turret with no material, at two builds.
 */
function texturedGlb(opts: { cutout?: boolean; maps?: boolean; looks?: boolean } = {}): Uint8Array {
  const views: Uint8Array[] = [];
  const strides: Record<number, number> = {};
  const accessors: object[] = [];
  const view = (b: Uint8Array, stride?: number) => {
    if (stride) strides[views.length] = stride;
    return views.push(b) - 1;
  };
  const acc = (a: object) => accessors.push(a) - 1;
  const meshes: object[] = [];
  const prim = (lo: number[], hi: number[], extra: (attrs: Record<string, number>) => Record<string, unknown>) => {
    const { p, i } = box(lo, hi);
    const attrs: Record<string, number> = { POSITION: acc({ bufferView: view(bytes(p)), componentType: 5126, count: 8, type: 'VEC3' }) };
    const idx = acc({ bufferView: view(bytes(i)), componentType: 5123, count: 36, type: 'SCALAR' });
    return { attributes: attrs, indices: idx, ...extra(attrs) };
  };
  const uv = new Float32Array(16);
  for (let c = 0; c < 8; c++) {
    uv[c * 2] = c & 1;
    uv[c * 2 + 1] = c & 2 ? 1 : 0;
  }
  // Colours as normalized bytes, 4 a vertex, every vertex 8 bytes apart.
  const col = new Uint8Array(64);
  for (let c = 0; c < 8; c++) col.set([255, 0, 0, 255], c * 8);
  const nodes: { name: string; mesh?: number; children?: number[]; extras?: object }[] = [{ name: 'unit', children: [], extras: { anchor: 'ground' } }];
  for (let l = 0; l < 2; l++) {
    const hull = meshes.push({
      primitives: [
        prim([-3, 0, -1.5], [3, 1.5, 1.5], (a) => ({
          attributes: { ...a, TEXCOORD_0: acc({ bufferView: view(bytes(uv)), componentType: 5126, count: 8, type: 'VEC2' }) },
          material: 0,
          // A winter look: the paint drawn with material 2 (its own image).
          ...(opts.looks ? { extensions: { KHR_materials_variants: { mappings: [{ material: 0, variants: [0] }, { material: 2, variants: [1] }] } } } : {}),
        })),
        prim([0, 1.5, -0.5], [1, 2, 0.5], (a) => ({ attributes: { ...a, COLOR_0: acc({ bufferView: view(col, 8), componentType: 5121, normalized: true, count: 8, type: 'VEC4' }) }, material: 1 })),
      ],
    }) - 1;
    const turret = meshes.push({ primitives: [prim([-1, 2, -1], [1, 2.6, 1], () => ({}))] }) - 1;
    const li = nodes.push({ name: `lod${l}`, children: [] }) - 1;
    nodes[0].children!.push(li);
    nodes[li].children!.push(nodes.push({ name: 'hull', mesh: hull }) - 1, nodes.push({ name: 'turret', mesh: turret, extras: { joint: 'yaw', pivot: [0, 2, 0] } }) - 1);
  }
  const image = view(png(64, 32));
  const images: object[] = [{ bufferView: image, mimeType: 'image/png' }];
  const textures: object[] = [{ source: 0 }];
  const add = (b: Uint8Array, mime: string) => {
    images.push({ bufferView: view(b), mimeType: mime });
    return textures.push({ source: images.length - 1 }) - 1;
  };
  const maps = opts.maps ? { nrm: add(jpeg(32, 16), 'image/jpeg'), mr: add(jpeg(32, 16), 'image/jpeg') } : null;
  const materials: object[] = [
    {
      pbrMetallicRoughness: {
        baseColorFactor: [0.5, 0.5, 0.5, 1],
        baseColorTexture: { index: 0 },
        ...(maps ? { metallicRoughnessTexture: { index: maps.mr }, roughnessFactor: 0.8, metallicFactor: 0.5 } : {}),
      },
      ...(maps ? { normalTexture: { index: maps.nrm, scale: 0.7 }, occlusionTexture: { index: maps.mr } } : {}),
      extras: { kind: 'paint' },
      ...(opts.cutout ? { alphaMode: 'MASK', alphaCutoff: 0.4 } : {}),
    },
    { pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 0.4] }, alphaMode: 'BLEND', extras: { kind: 'Glass' } },
  ];
  const json: Record<string, unknown> = { nodes, meshes, accessors, materials, textures, images };
  if (opts.looks) {
    materials.push({ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], baseColorTexture: { index: add(jpeg(128, 64), 'image/jpeg') } }, extras: { kind: 'paint' } });
    json.extensionsUsed = ['KHR_materials_variants'];
    json.extensions = { KHR_materials_variants: { variants: [{ name: 'summer', extras: { default: true, env: 'summer' } }, { name: 'winter', extras: { env: 'winter', team: 'RU', label: 'Winter' } }] } };
  }
  return glb(json, views, strides);
}

/** An untextured unit as the packs had them: one primitive a part, no materials. */
function plainGlb(): Uint8Array {
  const views: Uint8Array[] = [];
  const accessors: object[] = [];
  const meshes: object[] = [];
  const nodes: { name: string; mesh?: number; children?: number[] }[] = [{ name: 'unit', children: [] }];
  for (let l = 0; l < 2; l++) {
    const li = nodes.push({ name: `lod${l}`, children: [] }) - 1;
    nodes[0].children!.push(li);
    const { p, i } = box([-2, 0, -1], [2, 1, 1]);
    accessors.push({ bufferView: views.push(bytes(p)) - 1, componentType: 5126, count: 8, type: 'VEC3' });
    accessors.push({ bufferView: views.push(bytes(i)) - 1, componentType: 5123, count: 36, type: 'SCALAR' });
    meshes.push({ primitives: [{ attributes: { POSITION: accessors.length - 2 }, indices: accessors.length - 1 }] });
    nodes[li].children!.push(nodes.push({ name: 'hull', mesh: meshes.length - 1 }) - 1);
  }
  return glb({ nodes, meshes, accessors }, views);
}

const asMesh = (m: ModelFigure, skinAt?: { at: string; tag: string }): MeshFigureData => ({ ...m, ...(skinAt ? { skinAt } : {}) }) as MeshFigureData;

describe('model skins: reading', () => {
  it('reads half floats, image sizes and strided normalized accessors', () => {
    for (const x of [0, 1, -1, 0.5, 0.123, 3.75, 1000, 1e-5]) expect(halfValue(halfBits(x))).toBeCloseTo(x, x < 1 ? 3 : 0);
    expect(Number.isNaN(halfValue(halfBits(NaN)))).toBe(true);
    expect(imageSize(png(640, 480))).toEqual({ w: 640, h: 480, png: true });
    expect(imageSize(jpeg(300, 200))).toEqual({ w: 300, h: 200, png: false });
    expect(imageSize(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    const bin = new Uint8Array([255, 128, 9, 9, 0, 255, 9, 9]);
    const r = readFloats({ accessors: [{ bufferView: 0, componentType: 5121, normalized: true, count: 2, type: 'VEC2' }], bufferViews: [{ byteLength: 8, byteStride: 4 }] }, bin, 0);
    expect(r?.comps).toBe(2);
    expect([...r!.data].map((x) => +x.toFixed(3))).toEqual([1, 0.502, 0, 1]);
  });

  it('reads every primitive of a part with its materials, colours, image and texture coordinates', () => {
    const m = figureFromModelGlb(texturedGlb());
    expect(m.parts.map((p) => p.name)).toEqual(['hull', 'turret']);
    const c = lodCounts(lodWords(m.lods[0]))!;
    // Both of the hull's primitives, not only its first.
    expect(c.nv).toEqual([16, 8]);
    expect(c.nt).toEqual([24, 12]);
    expect(m.materials).toHaveLength(2);
    expect(m.materials![0].color[0]).toBeCloseTo(toSrgb(0.5), 4);
    expect(m.materials![0]).toMatchObject({ image: 0, kind: 'paint' });
    expect(m.materials![1]).toMatchObject({ alpha: 'blend', kind: 'glass' });
    expect(m.materials![1].color[3]).toBeCloseTo(0.4, 4);
    expect(m.images).toEqual([{ w: 64, h: 32, png: true, src: 0 }]);
    const sk = decodeSkin(asMesh(m), 0)!;
    expect(sk[0]!.runs).toEqual([0, 12, 1, 12]);
    expect(sk[1]!.runs).toEqual([NO_MATERIAL, 12]);
    // The image's corner as given; the glass box's own colour (red), and no texture coordinates there.
    expect([sk[0]!.uv[2], sk[0]!.uv[3]]).toEqual([1, 0]);
    expect([...sk[0]!.col.subarray(32, 36)].map((x) => +x.toFixed(2))).toEqual([1, 0, 0, 1]);
    expect(Number.isNaN(sk[0]!.uv[16])).toBe(true);
  });

  it('keeps the look through the servers\' binary form, and an untextured model as it was', () => {
    const m = figureFromModelGlb(texturedGlb());
    const back = decodePackFigure(encodePackFigure(m)) as unknown as ModelFigure;
    expect(back.skins!.map((s) => [...lodWords(s)])).toEqual(m.skins!.map((s) => [...s]));
    expect(back.lods.map((s) => [...lodWords(s)])).toEqual(m.lods.map((s) => [...s]));
    expect(back.materials).toEqual(m.materials);
    expect(back.images).toEqual(m.images);
    const plain = figureFromModelGlb(plainGlb());
    expect(plain.skins).toBeUndefined();
    expect(plain.materials).toBeUndefined();
    const t = buildMeshFigure(asMesh(plain, { at: '/u/x', tag: 't' }));
    expect(t.skin).toBeUndefined();
    expect(t.fixedX).toBeUndefined();
    expect(t.team.length / 7).toBe(36);
  });

  it('splits a part over 65,535 vertices into pieces that move with it', () => {
    // A strip of 70,000 vertices (triangles of three fresh corners each).
    const n = 69_999;
    const p = new Float32Array(n * 3);
    for (let v = 0; v < n; v++) p.set([v * 0.001, v % 3 === 1 ? 1 : 0, v % 3 === 2 ? 1 : 0], v * 3);
    const idx = Uint32Array.from({ length: n }, (_, k) => k);
    const views = [bytes(p), bytes(idx)];
    const accessors = [
      { bufferView: 0, componentType: 5126, count: n, type: 'VEC3' },
      { bufferView: 1, componentType: 5125, count: n, type: 'SCALAR' },
    ];
    const g = glb(
      {
        nodes: [{ name: 'unit', children: [1] }, { name: 'lod0', children: [2] }, { name: 'turret', mesh: 0, extras: { joint: 'yaw', pivot: [0, 0, 0] } }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
        accessors,
        materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.2, 0.3, 0.1, 1] } }],
      },
      views,
    );
    const m = figureFromModelGlb(g);
    expect(m.parts.map((q) => q.of)).toEqual([undefined, 0]);
    expect(m.parts[0].joint).toBe('yaw');
    const c = lodCounts(lodWords(m.lods[0]))!;
    expect(c.nv.reduce((s, x) => s + x, 0)).toBe(n);
    expect(Math.max(...c.nv)).toBeLessThanOrEqual(0xffff);
    expect(c.nt.reduce((s, x) => s + x, 0)).toBe(n / 3);
  });
});

describe('model skins: surface maps and looks', () => {
  it('reads normal, metal/roughness and occlusion maps and the factors; a plain file keeps none', () => {
    const m = figureFromModelGlb(texturedGlb({ maps: true }));
    expect(m.materials![0]).toMatchObject({ image: 0, normal: 1, normalScale: 0.7, mr: 2, ao: 2, rough: 0.8, metal: 0.5 });
    expect(m.images!.map((i) => [i.w, i.h, i.png, i.src])).toEqual([[64, 32, true, 0], [32, 16, false, 1], [32, 16, false, 2]]);
    // The glass has no factors: the plain look (rough 1, metal 0), never glTF's default metal.
    expect(m.materials![1].metal).toBeUndefined();
    const plain = figureFromModelGlb(texturedGlb());
    expect(plain.materials![0].normal).toBeUndefined();
    expect(plain.materials![0].rough).toBeUndefined();
    const back = decodePackFigure(encodePackFigure(m)) as unknown as ModelFigure;
    expect(back.materials).toEqual(m.materials);
  });

  it('puts the maps cell for cell in a surface atlas; without maps there is none', () => {
    const m = asMesh(figureFromModelGlb(texturedGlb({ maps: true })), { at: '/u/test/a', tag: 't' });
    const t = buildMeshFigure(m);
    expect(t.skin!.surface).toBe(true);
    expect(t.skin!.cells[0]).toMatchObject({ src: 0, nrm: 1, nscale: 0.7, mr: 2, ao: 2, rough: 0.8, metal: 0.5 });
    const plain = buildMeshFigure(asMesh(figureFromModelGlb(texturedGlb()), { at: '/u/test/b', tag: 't' }));
    expect(plain.skin!.surface).toBeUndefined();
    expect(plain.skin!.cells[0].nrm).toBeUndefined();
    // Half size, cells at half their places (even numbers all).
    for (const c of t.skin!.cells) expect([c.x, c.y, c.w, c.h].every((x) => x % 2 === 0)).toBe(true);
  });

  it('writes the surface cell: the map\'s normal at its strength, roughness and metal times the factors', () => {
    const px = new Uint8Array(2 * 1 * 4);
    const nrm = new Uint8ClampedArray([228, 28, 255, 255, 128, 128, 255, 255]);
    const mr = new Uint8ClampedArray([255, 200, 100, 255, 255, 0, 255, 255]);
    surfaceCell(px, 2, 0, 0, 2, 1, { rough: 0.5, metal: 1, nscale: 0.5 }, nrm, mr);
    expect([...px]).toEqual([178, 78, 100, 100, 128, 128, 0, 255]);
    surfaceCell(px, 2, 0, 0, 2, 1, { rough: 0.25 }, null, null);
    expect([...px]).toEqual([128, 128, 64, 0, 128, 128, 64, 0]);
    // A gutter: the edge copied out.
    const g = new Uint8Array(6 * 6 * 4);
    g.set([9, 8, 7, 6], ((2 * 6) + 2) * 4);
    fillGutter(g, 6, 6, 2, 2, 1, 1, 2);
    expect([...g.subarray(0, 4)]).toEqual([9, 8, 7, 6]);
    expect([...g.subarray((5 * 6 + 5) * 4, (5 * 6 + 5) * 4 + 4)]).toEqual([0, 0, 0, 0]);
    expect([...g.subarray((4 * 6 + 4) * 4, (4 * 6 + 4) * 4 + 4)]).toEqual([9, 8, 7, 6]);
  });

  it('reads the looks, the default first, and lays a look\'s image into the same cell', () => {
    const m = figureFromModelGlb(texturedGlb({ looks: true }));
    expect(m.variants!.map((v) => [v.name, v.default ?? false, v.env, v.team, v.map])).toEqual([
      ['summer', true, 'summer', undefined, []],
      ['winter', false, 'winter', 'RU', [0, 2]],
    ]);
    // The winter material is drawn only in its look: no cell of its own by default.
    expect(m.materials![2].spare).toBe(true);
    const t = buildMeshFigure(asMesh(m, { at: '/u/test/c', tag: 't' }));
    const ref = t.skin!;
    expect(ref.cells).toHaveLength(1);
    // The paint's cell is sized for the larger winter image (128 x 64 against 64 x 32).
    expect([ref.cells[0].w, ref.cells[0].h]).toEqual([128, 64]);
    expect(ref.looks).toHaveLength(1);
    const winter = lookSkin(ref, 1);
    expect(winter.key).not.toBe(ref.key);
    expect(winter.cells[0]).toMatchObject({ src: 1, x: ref.cells[0].x, y: ref.cells[0].y, w: 128, h: 64 });
    for (const c of winter.cells[0].tint) expect(c).toBeCloseTo(1, 6);
    expect(lookSkin(ref, 1)).toBe(winter);
    expect(lookSkin(ref, 0).key).toBe(ref.key);
    expect(lookSkin(ref, 0).looks).toBeUndefined();
    // The look survives the servers' binary form.
    const back = decodePackFigure(encodePackFigure(m)) as unknown as ModelFigure;
    expect(back.variants).toEqual(m.variants);
  });
});

describe('model skins: atlas and builds', () => {
  it('lays images out with gutters in a power-of-two atlas, and packs places in it in one float', () => {
    const l = skinLayout(
      [
        { w: 512, h: 256, png: true, src: 0 },
        { w: 100, h: 300, png: false, src: 1 },
      ],
      [{ color: [1, 1, 1, 1], image: 0 }, { color: [1, 0.5, 0.5, 1], image: 1 }, { color: [1, 1, 1, 1] }, { color: [1, 1, 1, 1], image: 0 }],
    )!;
    expect(l.cellOf).toEqual([0, 1, -1, 0]);
    expect([l.w, l.h].every((x) => (x & (x - 1)) === 0)).toBe(true);
    const [a, b] = l.cells;
    const apart = a.x + a.w + SKIN_GUTTER <= b.x - SKIN_GUTTER || b.x + b.w + SKIN_GUTTER <= a.x - SKIN_GUTTER || a.y + a.h + SKIN_GUTTER <= b.y - SKIN_GUTTER || b.y + b.h + SKIN_GUTTER <= a.y - SKIN_GUTTER;
    expect(apart).toBe(true);
    for (const c of l.cells) expect(c.x >= SKIN_GUTTER && c.y >= SKIN_GUTTER && c.x + c.w + SKIN_GUTTER <= l.w && c.y + c.h + SKIN_GUTTER <= l.h).toBe(true);
    const q = packSkinUv(a, 0.25, 0.75, l.w, l.h);
    expect(Math.fround(q)).toBe(q);
    const [u, v] = unpackSkinUv(q)!;
    expect(u * l.w).toBeCloseTo(a.x + 0.25 * a.w, 0);
    expect(v * l.h).toBeCloseTo(a.y + 0.75 * a.h, 0);
    expect(unpackSkinUv(0)).toBeNull();
    expect(skinBytes(2048, 2048)).toBeLessThan(23e6);
  });

  it('places only the builds drawn big in the atlas; far builds keep the colours', () => {
    const m = asMesh(figureFromModelGlb(texturedGlb()), { at: '/__heat3d/model-pack/u/test/a', tag: 't1' });
    const t = buildMeshFigure(m);
    expect(t.skin).toMatchObject({ at: '/__heat3d/model-pack/u/test/a', tag: 't1', w: 128, h: 64 });
    const x = t.fixedX!;
    const nf = t.fixed.length / 7;
    expect(x.length).toBe(nf * 2);
    let placed = 0;
    let washedPaint = 0;
    for (let v = 0; v < nf; v++) {
      if (x[v * 2 + 1] < 0) placed++;
      if (tintOf(x[v * 2]).wash) washedPaint++;
    }
    // The painted box (12 triangles) in the atlas and washed; the glass box neither.
    expect(placed).toBe(36);
    expect(washedPaint).toBe(36);
    // The turret has no material: drawn in the team's colour as before.
    expect(t.team.length / 7).toBe(36);
    const mesh = meshOf(t);
    expect(mesh.skin?.key).toBe(t.skin!.key);
    let teamTint = 0;
    let inAtlas = 0;
    for (let v = 0; v < mesh.count; v++) {
      if (mesh.data[v * 24 + 11] === TINT_TEAM) teamTint++;
      if (mesh.data[v * 24 + SKIN_AT] < 0) inAtlas++;
    }
    expect(teamTint).toBe(36);
    expect(inAtlas).toBe(36);
    // Far off: the same colours and wash, no atlas.
    const far = t.far!();
    expect(far.skin).toBeUndefined();
    expect([...far.fixedX!].filter((_, k) => k % 2 === 1).every((u) => u === 0)).toBe(true);
    expect([...far.fixedX!].filter((_, k) => k % 2 === 0 && tintOf(_).wash).length).toBe(36);
    // Without the model's file to read images from, no build is placed.
    expect(buildMeshFigure(asMesh(figureFromModelGlb(texturedGlb()))).skin).toBeUndefined();
  });

  it('cuts out a MASK material at its threshold', () => {
    const t = buildMeshFigure(asMesh(figureFromModelGlb(texturedGlb({ cutout: true })), { at: '/u/a', tag: 't' }));
    const cuts = new Set<number>();
    for (let v = 0; v < t.fixed.length / 7; v++) if (t.fixedX![v * 2 + 1] < 0) cuts.add(tintOf(t.fixedX![v * 2]).cut);
    expect([...cuts].map((c) => +c.toFixed(3))).toEqual([+(Math.round(0.4 * 255) / 255).toFixed(3)]);
  });

  it('washes paint with the team, the same on the CPU and in the shaders', () => {
    expect(tintWord(false, true, 0.5)).toBe(TINT_WASH + TINT_CUT * 128);
    expect(tintOf(tintWord(true, false))).toEqual({ team: true, wash: false, cut: 0, amount: PAINT_WASH, person: false });
    const red = washed([0.4, 0.4, 0.4], [1, 0, 0]);
    expect(red[0]).toBeGreaterThan(red[1]);
    expect(red[1]).toBeCloseTo(0.4 * (1 - PAINT_WASH), 5);
    for (const src of [figureGlslVs(), figureWgsl()]) expect(src).toContain('lookColour');
    expect(figureGlslFs(true)).toContain('uniform sampler2D uSkin');
    expect(figureGlslVs(true)).toContain('flat out vec3 vSkin');
    expect(figureWgsl(true)).toContain('textureSample(skinTex, skinSampler, in.uv)');
    expect(figureWgsl()).not.toContain('skinTex');
  });

  // FB12-M3: with detailed textured models the teams must read clearly, the textures still readable.
  it("washes paint strongly enough to tell the teams apart, keeping the texture's light and dark", () => {
    const red = [0.9, 0.15, 0.1];
    const blue = [0.1, 0.35, 0.95];
    for (const g of [0.15, 0.4, 0.7]) {
      const r = washed([g, g, g], red);
      const b = washed([g, g, g], blue);
      // The same grey paint on the two sides: clearly apart (0.22 gave 0.08 on dark camouflage, 0.21 on mid grey).
      expect(Math.hypot(r[0] - b[0], r[1] - b[1], r[2] - b[2]), `grey ${g}`).toBeGreaterThan(g < 0.3 ? 0.12 : 0.3);
    }
    // A texture's light and dark parts keep at least 60 % of their difference.
    const light = washed([0.6, 0.6, 0.6], red);
    const dark = washed([0.2, 0.2, 0.2], red);
    expect((light[1] - dark[1]) / 0.4).toBeGreaterThanOrEqual(0.6);
    expect(PAINT_WASH).toBeLessThanOrEqual(0.4);
  });

  it('halves atlas levels and multiplies the material colour into a cell', () => {
    const px = new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 255]);
    const h = halve(px, 2, 2);
    expect([h.w, h.h]).toEqual([1, 1]);
    expect([...h.data]).toEqual([128, 128, 128, 255]);
    const odd = halve(new Uint8Array(3 * 1 * 4).fill(200), 3, 1);
    expect([odd.w, odd.h, odd.data[0]]).toEqual([1, 1, 200]);
    const cell = new Uint8Array(2 * 2 * 4).fill(200);
    tintCell(cell, 2, 1, 0, 1, 2, [0.5, 1, 1, 1]);
    expect([cell[0], cell[4], cell[5], cell[12]]).toEqual([200, 100, 200, 100]);
  });

  it("keeps a cut-out's clear texels out of its strands' colour, at every level", () => {
    // Two dark strand texels, two clear ones that read back white (a canvas divides by an alpha of 1).
    const px = new Uint8Array([30, 20, 10, 255, 255, 255, 255, 1, 30, 20, 10, 255, 255, 255, 255, 0]);
    const h = halve(px.slice(), 2, 2, true);
    expect([...h.data]).toEqual([30, 20, 10, 128]); // kept by a cut at 0.5, and as dark as the strands
    expect([...halve(px.slice(), 2, 2).data.slice(0, 3)]).toEqual([143, 138, 133]); // the old straight mean: light
    // Read back, the clear texels take the cell's own colour, so filtering next to them stays dark.
    const cell = px.slice();
    clearTexels(cell, 2, 2, 0, 0, 2, 2, 0);
    expect([...cell]).toEqual([30, 20, 10, 255, 30, 20, 10, 1, 30, 20, 10, 255, 30, 20, 10, 0]);
    // An opaque cell, and the surface atlas (alpha = metal), are left as they were.
    const opaque = new Uint8Array(16).fill(255);
    clearTexels(opaque, 2, 2, 0, 0, 2, 2, 0);
    expect([...opaque]).toEqual(new Array(16).fill(255));
    expect([...halve(new Uint8Array([128, 128, 255, 0, 128, 128, 255, 255, 128, 128, 255, 0, 128, 128, 255, 0]), 2, 2).data]).toEqual([128, 128, 255, 64]);
  });
});

describe('model skins: the app\'s limits', () => {
  // Eight images of 1024: more than a 2048 atlas holds at full size.
  const images = Array.from({ length: 8 }, (_, i) => ({ w: 1024, h: 1024, png: true, src: i }));
  const materials = images.map((_, i) => ({ color: [1, 1, 1, 1] as [number, number, number, number], image: i }));

  it('a browser: atlases of 2048, images of 1024 at most, four looks', () => {
    expect([SKIN_MAX_SIDE, SKIN_CELL_MAX, MAX_VARIANTS]).toEqual([2048, 1024, 4]);
    const l = skinLayout(images, materials, undefined, skinLimitsFor(false))!;
    expect(Math.max(l.w, l.h)).toBeLessThanOrEqual(2048);
    expect(l.cells.every((c) => c.w < 1024)).toBe(true);
  });

  it('the app: the images at full size in an atlas of up to 4096, every look kept', () => {
    const l = skinLayout(images, materials, undefined, skinLimitsFor(true))!;
    expect(Math.max(l.w, l.h)).toBeLessThanOrEqual(SKIN_MAX_SIDE_APP);
    expect(Math.max(l.w, l.h)).toBeGreaterThan(2048);
    expect(l.cells.every((c) => c.w === 1024 && c.h === 1024)).toBe(true);
    // A place packed in one float still lands within a texel of the largest atlas.
    const a = l.cells[7];
    const [u, v] = unpackSkinUv(packSkinUv(a, 0.3, 0.6, l.w, l.h))!;
    expect(Math.abs(u * l.w - (a.x + 0.3 * a.w))).toBeLessThanOrEqual(1);
    expect(Math.abs(v * l.h - (a.y + 0.6 * a.h))).toBeLessThanOrEqual(1);
    // A model a browser's atlas holds at full size is laid out the same either way.
    const small = images.slice(0, 3).map((im) => ({ ...im, w: 512, h: 512 }));
    const app = skinLayout(small, materials.slice(0, 3), undefined, skinLimitsFor(true))!;
    expect(app).toEqual(skinLayout(small, materials.slice(0, 3), undefined, skinLimitsFor(false)));
    expect(app.cells.every((c) => c.w === 512)).toBe(true);
  });

  it('the app keeps a model\'s sixth look; a browser its first four', () => {
    const mats: ModelMaterial[] = Array.from({ length: 7 }, () => ({ color: [1, 1, 1, 1] as [number, number, number, number] }));
    const g = {
      extensions: { KHR_materials_variants: { variants: Array.from({ length: 6 }, (_, i) => ({ name: `look${i}` })) } },
      meshes: [{ primitives: [{ material: 0, extensions: { KHR_materials_variants: { mappings: Array.from({ length: 6 }, (_, i) => ({ material: i + 1, variants: [i] })) } } }] }],
    };
    expect(modelVariants(g, mats.map((m) => ({ ...m })), 4)).toHaveLength(4);
    expect(modelVariants(g, mats.map((m) => ({ ...m })), skinLimitsFor(true).variants)).toHaveLength(6);
  });
});
