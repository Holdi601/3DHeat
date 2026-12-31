/**
 * A synthetic level with plants (docs/model-levels.md, "Plants"): a hilly ground square and `trees` trees of four
 * kinds on it, in the plants contract (`plants:*` nodes, EXT_mesh_gpu_instancing). For the plants probe
 * (tools/probe-plants.mjs) and for trying the plants by hand. `--trees=0` writes the same ground without any.
 *
 *   node tools/make-plants-level.mjs --out=level.glb [--trees=1000000] [--size=4000]
 */
import { writeFileSync } from 'node:fs';

/** The ground's height at (x, z): gentle hills, 0 to ~60. */
export const groundAt = (x, z) => 30 + 18 * Math.sin(x / 310) * Math.cos(z / 270) + 9 * Math.sin((x + z) / 140);

/** A cone of `seg` sides in `tiers` tiers on a trunk: the near shape, about 4 * seg * tiers triangles. */
function cone(height, width, seg, tiers, leaf, bark) {
  const pos = [];
  const nrm = [];
  const col = [];
  const idx = [];
  const ring = (y, r, c) => {
    const start = pos.length / 3;
    for (let i = 0; i < seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      pos.push(Math.cos(a) * r, y, Math.sin(a) * r);
      const ny = width / height;
      const l = Math.hypot(1, ny);
      nrm.push(Math.cos(a) / l, ny / l, Math.sin(a) / l);
      col.push(...c);
    }
    return start;
  };
  const tip = (y, c) => {
    pos.push(0, y, 0);
    nrm.push(0, 1, 0);
    col.push(...c);
    return pos.length / 3 - 1;
  };
  // Trunk: a thin prism up to a fifth of the height.
  const t0 = ring(0, width * 0.08, bark);
  const t1 = ring(height * 0.22, width * 0.08, bark);
  for (let i = 0; i < seg; i++) {
    const j = (i + 1) % seg;
    idx.push(t0 + i, t1 + i, t0 + j, t0 + j, t1 + i, t1 + j);
  }
  for (let t = 0; t < tiers; t++) {
    const y0 = height * (0.15 + 0.8 * (t / tiers) * 0.85);
    const y1 = height * (0.15 + 0.85 * ((t + 1) / tiers)) + height * 0.1;
    const r = width * (1 - t / (tiers + 0.5));
    const base = ring(y0, r, leaf);
    const top = tip(Math.min(height, y1), leaf);
    for (let i = 0; i < seg; i++) idx.push(base + i, top, base + ((i + 1) % seg));
    for (let i = 1; i + 1 < seg; i++) idx.push(base, base + i, base + i + 1);
  }
  return { pos, nrm, col, idx };
}

export function plantsLevel(trees, size = 4000, clear = null) {
  const chunks = [];
  let length = 0;
  const views = [];
  const accessors = [];
  const add = (data, acc) => {
    const pad = (4 - (length % 4)) % 4;
    if (pad) chunks.push(new Uint8Array(pad));
    length += pad;
    chunks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    views.push({ buffer: 0, byteOffset: length, byteLength: data.byteLength });
    length += data.byteLength;
    accessors.push({ bufferView: views.length - 1, ...acc });
    return accessors.length - 1;
  };
  // The ground: a 257 x 257 grid.
  const n = 257;
  const g = new Float32Array(n * n * 3);
  let lo = Infinity;
  let hi = -Infinity;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * size;
      const z = (j / (n - 1)) * size;
      const y = groundAt(x, z);
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
      g.set([x, y, z], (j * n + i) * 3);
    }
  const gi = new Uint32Array((n - 1) * (n - 1) * 6);
  let k = 0;
  for (let j = 0; j < n - 1; j++)
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i;
      gi.set([a, a + n, a + 1, a + 1, a + n, a + n + 1], k);
      k += 6;
    }
  const G = add(g, { componentType: 5126, count: n * n, type: 'VEC3', min: [0, lo, 0], max: [size, hi, size] });
  const GI = add(gi, { componentType: 5125, count: gi.length, type: 'SCALAR' });
  const meshes = [{ name: 'ground', primitives: [{ attributes: { POSITION: G }, indices: GI, mode: 4 }] }];
  const nodes = [{ name: 'ground:plants-test', mesh: 0 }];
  const shape = (s) => {
    const P = add(new Float32Array(s.pos), { componentType: 5126, count: s.pos.length / 3, type: 'VEC3' });
    const N = add(new Float32Array(s.nrm), { componentType: 5126, count: s.nrm.length / 3, type: 'VEC3' });
    const C = add(new Uint8Array(s.col.flatMap((v, i) => (i % 3 === 2 ? [v, 255] : [v]))), { componentType: 5121, normalized: true, count: s.col.length / 3, type: 'VEC4' });
    const I = add(new Uint16Array(s.idx), { componentType: 5123, count: s.idx.length, type: 'SCALAR' });
    meshes.push({ primitives: [{ attributes: { POSITION: P, NORMAL: N, COLOR_0: C }, indices: I, mode: 4 }] });
    return meshes.length - 1;
  };
  const kinds = [
    ['spruce', 16, 4.5, [40, 78, 44]],
    ['pine', 18, 5, [58, 90, 50]],
    ['birch', 12, 4, [96, 128, 60]],
    ['bush', 3, 2.5, [70, 100, 50]],
  ];
  const per = Math.floor(trees / kinds.length);
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  if (trees > 0)
    kinds.forEach(([name, h, w, leaf], ki) => {
      const near = shape(cone(h, w, 10, 3, leaf, [90, 70, 50]));
      const far = shape(cone(h, w, 3, 1, leaf, [90, 70, 50]));
      const count = ki === kinds.length - 1 ? trees - per * (kinds.length - 1) : per;
      const t = new Float32Array(count * 3);
      const r = new Int16Array(count * 4);
      const s = new Float32Array(count * 3);
      let ylo = Infinity;
      let yhi = -Infinity;
      for (let i = 0; i < count; i++) {
        // Forests: clumps round a few hundred centres.
        const c = Math.floor(rnd() * 400);
        const cx = ((c * 7919) % 997) / 997 * size;
        const cz = ((c * 104729) % 991) / 991 * size;
        let x, z;
        do {
          x = Math.min(size, Math.max(0, cx + (rnd() - 0.5) * 300));
          z = Math.min(size, Math.max(0, cz + (rnd() - 0.5) * 300));
        } while (clear?.(x, z));
        const y = groundAt(x, z);
        ylo = Math.min(ylo, y);
        yhi = Math.max(yhi, y);
        t.set([x, y, z], i * 3);
        const a = rnd() * Math.PI * 2 - Math.PI;
        r.set([0, Math.round(Math.sin(a / 2) * 32767), 0, Math.round(Math.cos(a / 2) * 32767)], i * 4);
        s.fill(0.7 + rnd() * 0.6, i * 3, i * 3 + 3);
      }
      const T = add(t, { componentType: 5126, count, type: 'VEC3', min: [0, ylo, 0], max: [size, yhi, size] });
      const R = add(r, { componentType: 5122, normalized: true, count, type: 'VEC4' });
      const S = add(s, { componentType: 5126, count, type: 'VEC3' });
      nodes.push({
        name: `plants:plants-test ${name}`,
        mesh: near,
        extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: T, ROTATION: R, SCALE: S } } },
        extras: { kind: name, lods: [far], height: h * 1.3 },
      });
    });
  length += (4 - (length % 4)) % 4;
  const bin = Buffer.alloc(length);
  let o = 0;
  for (const c of chunks) {
    bin.set(c, o);
    o += c.length;
  }
  const json = Buffer.from(
    JSON.stringify({
      asset: { version: '2.0', generator: 'make-plants-level' },
      ...(trees > 0 ? { extensionsUsed: ['EXT_mesh_gpu_instancing'] } : {}),
      scene: 0,
      scenes: [{ nodes: nodes.map((_, i) => i) }],
      nodes,
      meshes,
      accessors,
      bufferViews: views,
      buffers: [{ byteLength: length }],
    }),
  );
  const jl = Math.ceil(json.length / 4) * 4;
  const out = Buffer.alloc(12 + 8 + jl + 8 + length, 0x20);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(jl, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  json.copy(out, 20);
  out.writeUInt32LE(length, 20 + jl);
  out.writeUInt32LE(0x004e4942, 24 + jl);
  bin.copy(out, 28 + jl);
  return out;
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('make-plants-level.mjs')) {
  const argv = process.argv.slice(2);
  const opt = (name, d) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;
  const out = opt('out', null);
  if (!out) {
    console.log('give --out=<file.glb>');
    process.exit(2);
  }
  const glb = plantsLevel(Number(opt('trees', 1_000_000)), Number(opt('size', 4000)));
  writeFileSync(out, glb);
  console.log(`wrote ${out}: ${(glb.length / 1e6).toFixed(1)} MB`);
}
