/**
 * A synthetic town (docs/model-levels.md, "Plants and placed models"): every kind of placed model the extractors
 * write, made up from scratch. On a ground square:
 *
 * - houses, a kind drawn as a structure (`extras.drawAs: "structure"`), three shapes with the game's own switch
 *   distances (`extras.lodDistances`): the near one of four primitives - brick walls from an image that repeats
 *   (TEXCOORD_0 past 1), a red roof, a floor between the storeys, see-through windows (glass) - the middle one
 *   walls and roof, the far one a plain box;
 * - fences, a structure kind placed by exact rows (`_ROW0`..`_ROW2`, stretched along the world's x);
 * - trees, a plant kind: a bark trunk and crossed leaf cards cut out of an image (alphaMode MASK);
 * - one ordinary (not instanced) structure, a hall, to compare the look against.
 *
 * Nothing in it comes from a game. For the tests (`src/data/placedModels.test.ts`) and for looking at the placed
 * structures by hand.
 *
 *   node tools/make-town-level.mjs --out=town.glb [--houses=400] [--trees=600] [--fences=200] [--size=800]
 */
import { writeFileSync } from 'node:fs';
import { png } from './synthetic-cars.mjs';

/** A brick wall image: rows of bricks, mortar between. */
const brick = () =>
  png(64, 64, (x, y) => {
    const row = Math.floor(y / 8);
    const mortar = y % 8 === 0 || (x + (row % 2) * 8) % 16 === 0;
    return mortar ? [200, 196, 186, 255] : [150 + ((x * 7 + y * 3) % 20), 70 + (row % 3) * 6, 52, 255];
  });

/** A leaf card: a round clump of leaves, see-through round and between them. */
const leaves = () =>
  png(64, 64, (x, y) => {
    const dx = (x - 31.5) / 32;
    const dy = (y - 31.5) / 32;
    const r = Math.hypot(dx, dy);
    const hole = (x * 13 + y * 7) % 11 < 3;
    return r < 0.95 && !hole ? [50 + ((x * 3) % 30), 110 + ((y * 5) % 40), 40, 255] : [40, 90, 30, 0];
  });

/** Collects positions, normals, UVs and indices of one primitive. */
class Prim {
  pos = [];
  nrm = [];
  uv = [];
  idx = [];
  /** A quad a, b, c, d (counter-clockwise seen from outside), its normal, its UVs from `u` and `v` across it. */
  quad(a, b, c, d, n, u = 1, v = 1) {
    const s = this.pos.length / 3;
    for (const p of [a, b, c, d]) this.pos.push(...p);
    for (let i = 0; i < 4; i++) this.nrm.push(...n);
    this.uv.push(0, v, u, v, u, 0, 0, 0);
    this.idx.push(s, s + 1, s + 2, s, s + 2, s + 3);
  }
  /** A box's four sides (and top and bottom with `caps`), UVs repeating every `tile` units. */
  box(x0, y0, z0, x1, y1, z1, caps = true, tile = 0) {
    const r = (w, h) => (tile ? [w / tile, h / tile] : [1, 1]);
    const [ux, uy] = r(x1 - x0, y1 - y0);
    const [uz] = r(z1 - z0, 0);
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], ux, uy);
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], ux, uy);
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], uz, uy);
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], uz, uy);
    if (!caps) return this;
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0]);
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0]);
    return this;
  }
}

/** A gable roof over [x0, x1] x [z0, z1] from `y` up `h`. */
function roof(x0, z0, x1, z1, y, h) {
  const p = new Prim();
  const xm = (x0 + x1) / 2;
  const l = Math.hypot(h, (x1 - x0) / 2);
  p.quad([x0, y, z1], [xm, y + h, z1], [xm, y + h, z0], [x0, y, z0], [-h / l, (x1 - x0) / 2 / l, 0]);
  p.quad([xm, y + h, z1], [x1, y, z1], [x1, y, z0], [xm, y + h, z0], [h / l, (x1 - x0) / 2 / l, 0]);
  // The gables.
  const s = p.pos.length / 3;
  p.pos.push(x0, y, z1, x1, y, z1, xm, y + h, z1, x1, y, z0, x0, y, z0, xm, y + h, z0);
  p.nrm.push(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, -1, 0, 0, -1);
  p.uv.push(0, 0, 1, 0, 0.5, 1, 0, 0, 1, 0, 0.5, 1);
  p.idx.push(s, s + 1, s + 2, s + 3, s + 4, s + 5);
  return p;
}

/** Windows: thin panes a hair outside the walls of a w x d house, two a side a storey. */
function windows(w, d, storeys, storey) {
  const p = new Prim();
  const e = 0.05;
  for (let f = 0; f < storeys; f++) {
    const y0 = f * storey + storey * 0.35;
    const y1 = y0 + storey * 0.4;
    for (const t of [0.25, 0.75]) {
      const x = -w / 2 + w * t;
      p.quad([x - 0.7, y0, d / 2 + e], [x + 0.7, y0, d / 2 + e], [x + 0.7, y1, d / 2 + e], [x - 0.7, y1, d / 2 + e], [0, 0, 1]);
      p.quad([x + 0.7, y0, -d / 2 - e], [x - 0.7, y0, -d / 2 - e], [x - 0.7, y1, -d / 2 - e], [x + 0.7, y1, -d / 2 - e], [0, 0, -1]);
    }
  }
  return p;
}

/** Two (or `n`) crossed cards `h` tall, `w` wide, from `y0` up, and a trunk. */
function cards(n, w, y0, h) {
  const p = new Prim();
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI;
    const cx = Math.cos(a) * (w / 2);
    const cz = Math.sin(a) * (w / 2);
    p.quad([-cx, y0, -cz], [cx, y0, cz], [cx, y0 + h, cz], [-cx, y0 + h, -cz], [-Math.sin(a), 0, Math.cos(a)]);
  }
  return p;
}

/**
 * The town as a glb. `houses`, `trees`, `fences` placements of each kind on a `size` square; `seed` for the
 * layout; `plain` leaves every image and colour out of it (an untextured level); `ownLevel: false` leaves the ground and
 * the hall out (a level of placed things only); `breakables` names what a replay can break (`_BREAKABLE`): each fence (ids 2000 on),
 * two walls in one cell placed once (3000 behind z 0, 3001 before it, its coarser shape too) and a door placed alone
 * (900, by its node's name); `simplifiedHouses` marks the houses' coarser shapes as the extractor's (`extras.lodSource: "simplified"`). The
 * town lies round the origin. Returns the file's bytes.
 */
export function townLevel({ houses = 400, trees = 600, fences = 200, size = 800, seed = 4242, simplifiedHouses = false, plain = false, ownLevel = true, breakables = false } = {}) {
  const chunks = [];
  let length = 0;
  const views = [];
  const accessors = [];
  const put = (bytes) => {
    const pad = (4 - (length % 4)) % 4;
    if (pad) chunks.push(new Uint8Array(pad));
    length += pad;
    chunks.push(bytes);
    views.push({ buffer: 0, byteOffset: length, byteLength: bytes.byteLength });
    length += bytes.byteLength;
    return views.length - 1;
  };
  const add = (data, acc) => {
    accessors.push({ bufferView: put(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)), ...acc });
    return accessors.length - 1;
  };
  const vec3 = (a) => {
    const f = new Float32Array(a);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    f.forEach((v, i) => {
      min[i % 3] = Math.min(min[i % 3], v);
      max[i % 3] = Math.max(max[i % 3], v);
    });
    return add(f, { componentType: 5126, count: f.length / 3, type: 'VEC3', min, max });
  };
  const scalars = (v) => add(new Uint32Array(v), { componentType: 5125, count: v.length, type: 'SCALAR' });
  /** A primitive of `p` with material `m`: UVs only where the material has an image. */
  const prim = (p, m, uv = false) => ({
    attributes: {
      POSITION: vec3(p.pos),
      NORMAL: add(new Float32Array(p.nrm), { componentType: 5126, count: p.nrm.length / 3, type: 'VEC3' }),
      ...(uv ? { TEXCOORD_0: add(new Float32Array(p.uv), { componentType: 5126, count: p.uv.length / 2, type: 'VEC2' }) } : {}),
    },
    indices: add(new Uint32Array(p.idx), { componentType: 5125, count: p.idx.length, type: 'SCALAR' }),
    material: m,
    mode: 4,
  });
  const images = [put(brick()), put(leaves())].map((bufferView) => ({ bufferView, mimeType: 'image/png' }));
  const BRICK = 0;
  const ROOF = 1;
  const GLASS = 2;
  const LEAF = 3;
  const BARK = 4;
  const FENCE = 5;
  const FLOOR = 6;
  const GROUND = 7;
  const materials = [
    { name: 'brick', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0 } },
    { name: 'roof', pbrMetallicRoughness: { baseColorFactor: [0.55, 0.2, 0.15, 1], metallicFactor: 0 } },
    { name: 'glass', alphaMode: 'BLEND', pbrMetallicRoughness: { baseColorFactor: [0.6, 0.8, 0.95, 0.35], metallicFactor: 0 }, extras: { kind: 'glass' } },
    { name: 'leaves', alphaMode: 'MASK', alphaCutoff: 0.5, doubleSided: true, pbrMetallicRoughness: { baseColorTexture: { index: 1 }, metallicFactor: 0 } },
    { name: 'bark', pbrMetallicRoughness: { baseColorFactor: [0.4, 0.3, 0.2, 1], metallicFactor: 0 } },
    { name: 'fence', pbrMetallicRoughness: { baseColorFactor: [0.75, 0.72, 0.65, 1], metallicFactor: 0 } },
    { name: 'floor', pbrMetallicRoughness: { baseColorFactor: [0.6, 0.58, 0.55, 1], metallicFactor: 0 } },
    { name: 'ground', pbrMetallicRoughness: { baseColorFactor: [0.42, 0.5, 0.32, 1], metallicFactor: 0 } },
  ];
  if (plain) for (const m of materials) delete m.pbrMetallicRoughness;
  const textures = [{ source: 0, sampler: 0 }, { source: 1, sampler: 1 }];
  const samplers = [{ wrapS: 10497, wrapT: 10497 }, { wrapS: 33071, wrapT: 33071 }];
  const meshes = [];
  const mesh = (name, primitives) => meshes.push({ name, primitives }) - 1;
  const nodes = [];
  // The town's corner: it lies round the origin, where the app's synthetic heat (`src/data/synth.ts`) lies too.
  const o = -size / 2;

  // The ground, and a hall in the middle of the town: an ordinary structure, two storeys, brick and glass.
  const g = new Prim();
  g.quad([o, 0, o + size], [o + size, 0, o + size], [o + size, 0, o], [o, 0, o], [0, 1, 0]);
  if (ownLevel) nodes.push({ name: 'ground:town-test', mesh: mesh('ground', [prim(g, GROUND)]) });
  const W = 10;
  const D = 8;
  const STOREY = 3.5;
  const hall = (ox, oz, s) => {
    const w = new Prim().box(ox - W * s, 0, oz - D * s, ox + W * s, 2 * STOREY, oz + D * s, false, 2);
    const f = new Prim().box(ox - W * s, STOREY - 0.15, oz - D * s, ox + W * s, STOREY + 0.15, oz + D * s, true);
    const r = roof(ox - W * s, oz - D * s, ox + W * s, oz + D * s, 2 * STOREY, 4);
    return [prim(w, BRICK, true), prim(f, FLOOR), prim(r, ROOF)];
  };
  if (ownLevel) nodes.push({ name: 'structure:town-test hall', mesh: mesh('hall', hall(0, 0, 1.5)) });

  // The house: near (walls, floor, roof, windows), middle (walls, roof), far (a box).
  const near = mesh('house near', [
    prim(new Prim().box(-W / 2, 0, -D / 2, W / 2, 2 * STOREY, D / 2, false, 2), BRICK, true),
    prim(new Prim().box(-W / 2, STOREY - 0.15, -D / 2, W / 2, STOREY + 0.15, D / 2, true), FLOOR),
    prim(roof(-W / 2, -D / 2, W / 2, D / 2, 2 * STOREY, 3), ROOF),
    prim(windows(W, D, 2, STOREY), GLASS),
  ]);
  const mid = mesh('house mid', [prim(new Prim().box(-W / 2, 0, -D / 2, W / 2, 2 * STOREY, D / 2, false, 2), BRICK, true), prim(roof(-W / 2, -D / 2, W / 2, D / 2, 2 * STOREY, 3), ROOF)]);
  const far = mesh('house far', [prim(new Prim().box(-W / 2, 0, -D / 2, W / 2, 2 * STOREY + 1.5, D / 2, true), ROOF)]);
  const fence = mesh('fence', [prim(new Prim().box(-0.5, 0, -0.05, 0.5, 1.2, 0.05, true), FENCE)]);
  const tree = mesh('tree near', [prim(new Prim().box(-0.25, 0, -0.25, 0.25, 4, 0.25, false), BARK), prim(cards(3, 6, 2.5, 6), LEAF, true)]);
  const treeFar = mesh('tree far', [prim(cards(2, 6, 0.5, 8), LEAF, true)]);

  let s = seed >>> 0;
  const rnd = () => (s = (s * 1103515245 + 12345) >>> 0) / 4294967296;
  /** TRANSLATION, ROTATION (about y) and SCALE of `n` placements from `at(i) -> [x, z, turn, scale]`. */
  const placements = (n, at) => {
    const t = new Float32Array(n * 3);
    const r = new Float32Array(n * 4);
    const sc = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const [x, z, a, k] = at(i);
      t.set([x, 0, z], i * 3);
      r.set([0, Math.sin(a / 2), 0, Math.cos(a / 2)], i * 4);
      sc.fill(k, i * 3, i * 3 + 3);
    }
    return { TRANSLATION: vec3(t), ROTATION: add(r, { componentType: 5126, count: n, type: 'VEC4' }), SCALE: add(sc, { componentType: 5126, count: n, type: 'VEC3' }) };
  };
  // Houses on a street grid round the hall; trees in the park to the west; fences along the streets.
  const side = Math.max(1, Math.ceil(Math.sqrt(houses)));
  const lot = (size * 0.8) / side;
  if (houses > 0)
    nodes.push({
      name: 'props:town-test house',
      mesh: near,
      extensions: { EXT_mesh_gpu_instancing: { attributes: placements(houses, (i) => [o + size * 0.1 + (i % side) * lot + lot / 2, o + size * 0.1 + Math.floor(i / side) * lot + lot / 2, Math.floor(rnd() * 4) * (Math.PI / 2) + 0.1, 0.9 + rnd() * 0.2]) } },
      extras: { kind: 'house', drawAs: 'structure', lods: [mid, far], lodDistances: [90, 260], ...(simplifiedHouses ? { lodSource: 'simplified' } : {}) },
    });
  if (trees > 0)
    nodes.push({
      name: 'plants:town-test tree',
      mesh: tree,
      extensions: { EXT_mesh_gpu_instancing: { attributes: placements(trees, () => [o + rnd() * size * 0.12, o + rnd() * size, rnd() * Math.PI * 2, 0.8 + rnd() * 0.5]) } },
      extras: { kind: 'tree', lods: [treeFar], lodDistances: [120] },
    });
  if (fences > 0) {
    // Each its exact rows: stretched along the world's x to the lot's width, not turned (`_ROW0`..`_ROW2`).
    const rows = [new Float32Array(fences * 4), new Float32Array(fences * 4), new Float32Array(fences * 4)];
    const t = new Float32Array(fences * 3);
    for (let i = 0; i < fences; i++) {
      const x = o + size * 0.1 + (i % side) * lot + lot / 2;
      const z = o + size * 0.1 + (Math.floor(i / side) % side) * lot + lot * 0.92;
      rows[0].set([lot * 0.8, 0, 0, x], i * 4);
      rows[1].set([0, 1, 0, 0], i * 4);
      rows[2].set([0, 0, 1, z], i * 4);
      t.set([x, 0, z], i * 3);
    }
    const attributes = { TRANSLATION: vec3(t) };
    rows.forEach((r, k) => (attributes[`_ROW${k}`] = add(r, { componentType: 5126, count: fences, type: 'VEC4' })));
    const ids = breakables ? Array.from({ length: fences }, (_, i) => String(2000 + i)) : null;
    if (ids) attributes._BREAKABLE = scalars(ids.map((_, i) => i + 1));
    nodes.push({ name: 'props:town-test fence', mesh: fence, extensions: { EXT_mesh_gpu_instancing: { attributes } }, extras: { kind: 'fence', drawAs: 'structure', ...(ids ? { breakables: ids } : {}) } });
  }

  if (breakables) {
    // Two walls 3 wide and 3 high, a metre apart: a baked level's cell. Its coarser shape has their two faces only.
    const cell = (caps) => {
      const p = new Prim().box(0, 0, -1.1, 3, 3, -1, caps).box(0, 0, 0, 3, 3, 0.1, caps);
      const m = prim(p, BRICK, true);
      const n = p.pos.length / 3;
      m.attributes._BREAKABLE = scalars(Array.from({ length: n }, (_, v) => (v < n / 2 ? 1 : 2)));
      return m;
    };
    const one = (x, z) => ({ EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: vec3([x, 0, z]) } } });
    nodes.push({ name: 'props:town-test cell 0', mesh: mesh('cell', [cell(true)]), extensions: one(20, 0), extras: { kind: 'cell 0', drawAs: 'structure', lods: [mesh('cell far', [cell(false)])], lodDistances: [40], lodSource: 'simplified', breakables: ['3000', '3001'] } });
    nodes.push({ name: 'structure:town-test door breakable 900', mesh: mesh('door', [prim(new Prim().box(0, 0, 0, 1, 2, 0.1), FLOOR)]), extensions: one(30, 0), extras: { kind: 'door', drawAs: 'structure' } });
  }

  length += (4 - (length % 4)) % 4;
  const bin = new Uint8Array(length);
  let at = 0;
  for (const c of chunks) {
    bin.set(c, at);
    at += c.byteLength;
  }
  const json = new TextEncoder().encode(
    JSON.stringify({
      asset: { version: '2.0', generator: 'make-town-level' },
      extensionsUsed: ['EXT_mesh_gpu_instancing'],
      scene: 0,
      scenes: [{ nodes: nodes.map((_, i) => i) }],
      nodes,
      meshes,
      materials,
      textures,
      samplers,
      images,
      accessors,
      bufferViews: views,
      buffers: [{ byteLength: length }],
    }),
  );
  const jl = Math.ceil(json.length / 4) * 4;
  const out = new Uint8Array(12 + 8 + jl + 8 + length);
  out.fill(0x20, 20, 20 + jl);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.length, true);
  dv.setUint32(12, jl, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(json, 20);
  dv.setUint32(20 + jl, length, true);
  dv.setUint32(24 + jl, 0x004e4942, true);
  out.set(bin, 28 + jl);
  return out;
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('tools/make-town-level.mjs')) {
  const argv = process.argv.slice(2);
  const opt = (name, d) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;
  const out = opt('out', null);
  if (!out) {
    console.log('give --out=<file.glb>');
    process.exit(2);
  }
  const glb = townLevel({ houses: Number(opt('houses', 400)), trees: Number(opt('trees', 600)), fences: Number(opt('fences', 200)), size: Number(opt('size', 800)) });
  writeFileSync(out, glb);
  console.log(`wrote ${out}: ${(glb.length / 1e6).toFixed(1)} MB`);
}
