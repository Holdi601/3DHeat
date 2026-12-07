/**
 * A made-up car file of version 3 (`H3DCARS3`, docs/race-replay-and-scene.md "Car files"), for tests and probes:
 * box saloons with a livery image on the paint, a number decal (MASK) on each flank, see-through glass (BLEND),
 * textured tyres whose tread repeats round the wheel, plain rims and tail lamps; a finest level and a coarse one.
 * Every car gets its own livery; the tyre, glass and decal images are shared (stored once in the file).
 *
 *   node tools/synthetic-cars.mjs out.h3dcars [cars=1] [game=synthetic] [first car number=9000]
 *
 * Nothing in it comes from a game.
 */
import { gzipSync, deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

// ------------------------------------------------------------------ PNG

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
/** An RGBA PNG of `w` x `h` from `px(x, y) -> [r, g, b, a]` (0-255). */
export function png(w, h, px) {
  const raw = new Uint8Array(h * (1 + w * 4));
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) raw.set(px(x, y), y * (1 + w * 4) + 1 + x * 4);
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array(0))];
  return concat(parts);
}
function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ------------------------------------------------------------------ images

const hsv = (h, s, v) => {
  const f = (n) => {
    const k = (n + h * 6) % 6;
    return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))));
  };
  return [f(5), f(3), f(1)];
};
/** A livery: the car's colour, a white stripe down the middle and a dark band along the sills. */
function livery(hue) {
  const base = hsv(hue, 0.85, 0.85);
  return png(256, 128, (x, y) => {
    if (y > 108) return [30, 30, 34, 255];
    if (Math.abs(x - 128 - (y - 64) * 0.3) < 14) return [245, 245, 245, 255];
    return [...base, 255];
  });
}
/** A round white number plate with a black bar "1" in it; transparent round it (a cut-out). */
const decal = () =>
  png(64, 64, (x, y) => {
    const r = Math.hypot(x - 31.5, y - 31.5);
    if (r > 28) return [0, 0, 0, 0];
    if (Math.abs(x - 32) < 5 && y > 14 && y < 50) return [10, 10, 10, 255];
    return [250, 250, 250, 255];
  });
const glass = () => png(16, 16, () => [40, 60, 80, 90]);
/** Tread: dark rubber with lighter grooves across. */
const tyre = () => png(64, 16, (x) => (x % 16 < 3 ? [70, 70, 72, 255] : [22, 22, 24, 255]));

// ------------------------------------------------------------------ geometry

/** A piece being made: vertices (file axes, metres), normals, uvs, faces by material. */
class Piece {
  pos = [];
  nrm = [];
  uv = [];
  faces = new Map();
  quad(material, corners, normal, uvs) {
    const base = this.pos.length;
    corners.forEach((c, i) => {
      this.pos.push(c);
      this.nrm.push(normal);
      this.uv.push(uvs[i]);
    });
    const list = this.faces.get(material) ?? [];
    list.push([base, base + 1, base + 2], [base, base + 2, base + 3]);
    this.faces.set(material, list);
  }
  tri(material, corners, normal, uvs) {
    const base = this.pos.length;
    corners.forEach((c, i) => {
      this.pos.push(c);
      this.nrm.push(normal);
      this.uv.push(uvs[i]);
    });
    const list = this.faces.get(material) ?? [];
    list.push([base, base + 1, base + 2]);
    this.faces.set(material, list);
  }
  /** The piece's bytes appended to `out` (int16 mm positions, int8 normals, uint16 faces, float32 uvs), its header entry. */
  write(out) {
    const pad = (n) => {
      while (out.length % n) out.push(0);
    };
    pad(4);
    const vertexAt = out.length;
    for (const p of this.pos) for (const v of p) push16(out, Math.round(v * 1000));
    const normalAt = out.length;
    for (const n of this.nrm) for (const v of n) out.push(Math.round(v * 127) & 255);
    pad(2);
    const faceAt = out.length;
    const groups = [];
    for (const [mat, list] of [...this.faces].sort((a, b) => a[0] - b[0])) {
      for (const f of list) for (const v of f) push16(out, v);
      groups.push([mat, list.length]);
    }
    pad(4);
    const uvAt = out.length;
    for (const [u, v] of this.uv) {
      const b = new Uint8Array(new Float32Array([u, v]).buffer);
      out.push(...b);
    }
    return { vertexAt, vertices: this.pos.length, normalAt, faceAt, faces: groups.reduce((n, g) => n + g[1], 0), groups, uvAt, uv2At: -1 };
  }
}
function push16(out, v) {
  out.push(v & 255, (v >> 8) & 255);
}

/** A box's six faces, `uv(face)` the corners' coordinates per face. */
function box(piece, material, [x0, y0, z0], [x1, y1, z1], uv = () => [[0, 0], [1, 0], [1, 1], [0, 1]], only = null) {
  const faces = {
    left: [[[x0, y1, z0], [x0, y1, z1], [x0, y0, z1], [x0, y0, z0]], [-1, 0, 0]],
    right: [[[x1, y1, z1], [x1, y1, z0], [x1, y0, z0], [x1, y0, z1]], [1, 0, 0]],
    front: [[[x0, y1, z1], [x1, y1, z1], [x1, y0, z1], [x0, y0, z1]], [0, 0, 1]],
    back: [[[x1, y1, z0], [x0, y1, z0], [x0, y0, z0], [x1, y0, z0]], [0, 0, -1]],
    top: [[[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], [0, 1, 0]],
    bottom: [[[x0, y0, z1], [x1, y0, z1], [x1, y0, z0], [x0, y0, z0]], [0, -1, 0]],
  };
  for (const [name, [corners, n]] of Object.entries(faces)) {
    if (only && !only.includes(name)) continue;
    piece.quad(typeof material === 'function' ? material(name) : material, corners, n, uv(name));
  }
}

const M = { paint: 0, decal: 1, glass: 2, taillight: 3, tyre: 4, rim: 5, trim: 6 };
const WHEELS = [
  [-0.82, 0.33, 1.35, 0.33],
  [0.82, 0.33, 1.35, 0.33],
  [-0.82, 0.33, -1.3, 0.33],
  [0.82, 0.33, -1.3, 0.33],
];

function bodyPiece(fine) {
  const p = new Piece();
  // The body: its sides show the whole livery (v down from the top: the sill band at the bottom).
  box(p, M.paint, [-0.9, 0.25, -2.2], [0.9, 0.95, 2.2]);
  if (!fine) return p;
  // The cabin: glass round it, a painted roof.
  box(p, (f) => (f === 'top' ? M.paint : M.glass), [-0.75, 0.95, -1.0], [0.75, 1.4, 0.8], (f) => (f === 'top' ? [[0, 0], [0.2, 0], [0.2, 0.2], [0, 0.2]] : [[0, 0], [1, 0], [1, 1], [0, 1]]), ['left', 'right', 'front', 'back', 'top']);
  // A number on each flank.
  for (const s of [-1, 1]) {
    const x = 0.9 * s;
    const c = s < 0 ? [[x, 0.85, -0.4], [x, 0.85, 0.4], [x, 0.4, 0.4], [x, 0.4, -0.4]] : [[x, 0.85, 0.4], [x, 0.85, -0.4], [x, 0.4, -0.4], [x, 0.4, 0.4]];
    p.quad(M.decal, c, [s, 0, 0], [[0, 0], [1, 0], [1, 1], [0, 1]]);
  }
  // Tail lamps and a dark grille.
  for (const s of [-1, 1]) p.quad(M.taillight, [[0.75 * s, 0.85, -2.2], [0.45 * s, 0.85, -2.2], [0.45 * s, 0.7, -2.2], [0.75 * s, 0.7, -2.2]].map((v) => [v[0], v[1], v[2] - 0.001]), [0, 0, -1], [[0, 0], [1, 0], [1, 1], [0, 1]]);
  p.quad(M.trim, [[-0.6, 0.7, 2.201], [0.6, 0.7, 2.201], [0.6, 0.4, 2.201], [-0.6, 0.4, 2.201]], [0, 0, 1], [[0, 0], [1, 0], [1, 1], [0, 1]]);
  return p;
}

function wheelPiece([x, y, z, r]) {
  const p = new Piece();
  const n = 20;
  const w = 0.24;
  const out = Math.sign(x);
  const xi = x - (out * w) / 2;
  const xo = x + (out * w) / 2;
  for (let k = 0; k < n; k++) {
    const a0 = (k / n) * Math.PI * 2;
    const a1 = ((k + 1) / n) * Math.PI * 2;
    const at = (a, rr, xx) => [xx, y + Math.cos(a) * rr, z + Math.sin(a) * rr];
    const am = (a0 + a1) / 2;
    // Tread: u goes round the wheel four times (the atlas does not repeat: each face is moved within the image).
    p.quad(M.tyre, [at(a0, r, xi), at(a1, r, xi), at(a1, r, xo), at(a0, r, xo)], [0, Math.cos(am), Math.sin(am)], [[(k / n) * 4, 0], [((k + 1) / n) * 4, 0], [((k + 1) / n) * 4, 1], [(k / n) * 4, 1]]);
    // Sidewall (tyre, the tread image's dark part) and the rim's face.
    for (const xx of [xi, xo]) {
      p.quad(M.tyre, [at(a0, r, xx), at(a1, r, xx), at(a1, r * 0.62, xx), at(a0, r * 0.62, xx)], [Math.sign(xx - x), 0, 0], [[0.3, 0.5], [0.4, 0.5], [0.4, 0.6], [0.3, 0.6]]);
      p.tri(M.rim, [[xx, y, z], at(a0, r * 0.62, xx), at(a1, r * 0.62, xx)], [Math.sign(xx - x), 0, 0], [[0, 0], [0, 0], [0, 0]]);
    }
  }
  return p;
}

/** A car's materials; its images are, in its own list: the decal, the glass, the tread, its livery. */
const MATERIALS = () => [
  { name: 'carpaint', kind: 'paint', colour: [0.7, 0.3, 0.3], texture: 3, roughness: 0.3, metallic: 0 },
  { name: 'number', kind: 'decal', colour: [0.9, 0.9, 0.9], texture: 0, alphaMode: 'MASK', alphaCutoff: 0.5 },
  { name: 'glass', kind: 'glass', colour: [0.16, 0.24, 0.31], texture: 1, alphaMode: 'BLEND' },
  { name: 'taillight', kind: 'taillight', colour: [0.6, 0.05, 0.05] },
  { name: 'tyre', kind: 'tyre', colour: [0.1, 0.1, 0.1], texture: 2, roughness: 0.9 },
  { name: 'rim', kind: 'rim', colour: [0.72, 0.73, 0.76], metallic: 1, roughness: 0.25 },
  { name: 'grille', kind: 'trim', colour: [0.08, 0.08, 0.09] },
];

/** A version 3 file of `count` cars of `game`, numbered from `first`: its bytes. */
export function syntheticCarFile(count = 1, game = 'synthetic', first = 9000) {
  const shared = [decal(), glass(), tyre()];
  const liveries = Array.from({ length: count }, (_, i) => livery((i * 0.618) % 1));
  // Images after the cars' data: the shared ones once, then each car's livery.
  const imageBlobs = [...shared, ...liveries];
  const meta = [[64, 64], [16, 16], [64, 16], ...liveries.map(() => [256, 128])];
  const cars = [];
  const datas = [];
  for (let i = 0; i < count; i++) {
    const raw = [];
    const fine = { distance: 30, parts: [{ name: 'body', role: 'body', pivot: [0, 0, 0], pieces: [bodyPiece(true).write(raw)] }] };
    WHEELS.forEach((w, k) => fine.parts.push({ name: `wheel${k}`, role: 'wheel', wheel: k, pivot: w.slice(0, 3), pieces: [wheelPiece(w).write(raw)] }));
    const coarse = { parts: [{ name: 'body', role: 'body', pivot: [0, 0, 0], pieces: [bodyPiece(false).write(raw)] }] };
    const bytes = new Uint8Array(raw);
    const gz = gzipSync(bytes);
    datas.push(gz);
    cars.push({
      key: `SYN_Saloon_${i}`,
      ordinals: [first + i],
      make: 'Synthetic',
      model: `Saloon_${i}`,
      year: 2020,
      height: 1.4,
      length: 4.4,
      wheels: WHEELS.map((w) => [...w]),
      lights: [[0.6, 0.78, -2.2], [-0.6, 0.78, -2.2]],
      wheelSize: 'estimate',
      materials: MATERIALS(),
      lods: [fine, coarse],
      rawBytes: bytes.length,
      dataBytes: gz.length,
      dataAt: 0,
      images: [],
    });
  }
  // The header's own length moves every offset after it: settle it.
  let start = 0;
  let header = new Uint8Array(0);
  for (let round = 0; round < 6; round++) {
    let at = start;
    cars.forEach((c, i) => {
      c.dataAt = at;
      at += datas[i].length;
    });
    const imageAt = [];
    for (const im of imageBlobs) {
      imageAt.push(at);
      at += im.length;
    }
    cars.forEach((c, i) => {
      // Each car's list: the shared three, then its livery.
      c.images = [0, 1, 2, 3 + i].map((k) => ({ at: imageAt[k], bytes: imageBlobs[k].length, mime: 'image/png', width: meta[k][0], height: meta[k][1] }));
    });
    header = new TextEncoder().encode(JSON.stringify({ format: 'heat3d-cars', version: 3, game, source: 'tools/synthetic-cars.mjs', cars }));
    const next = 12 + header.length + (-(12 + header.length) & 3);
    if (next === start) break;
    start = next;
  }
  const head = new Uint8Array(start).fill(32);
  head.set(new TextEncoder().encode('H3DCARS3'));
  new DataView(head.buffer).setUint32(8, header.length, true);
  head.set(header, 12);
  return concat([head, ...datas, ...imageBlobs]);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const out = process.argv[2];
  if (!out) throw new Error('usage: node tools/synthetic-cars.mjs out.h3dcars [cars=1] [game] [first car number]');
  const bytes = syntheticCarFile(Number(process.argv[3] ?? 1), process.argv[4] ?? 'synthetic', Number(process.argv[5] ?? 9000));
  writeFileSync(out, bytes);
  console.log(`${out}: ${bytes.length} bytes`);
}
