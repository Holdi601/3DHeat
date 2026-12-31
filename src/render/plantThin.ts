/**
 * Shapes for a wood far away, made from its last one.
 *
 * A wood of a big map is placed a block at a time: a shape of 100 m with some 250 trees in it, which its game ends in a
 * few triangles a tree. Those few are drawn as far as a block can be seen, and on a 400 km map that is 100,000 blocks
 * and more than 100 million triangles a frame, nearly all of trees a pixel wide. So where a tree is about that small,
 * one of two stands for both, as tall as it was and so much wider that the wood hides as much ground as it did: half
 * the triangles, and again further out. Only trees that stand apart are thinned: a
 * shape in one piece (a house, a hedge) has none to leave out.
 */
import { LOD_REF_FOCAL_PX, type PlantKind, type PlantShape } from './plants';

/**
 * A thinned shape is drawn from where its widened trees are this many pixels wide on the reference screen
 * (`LOD_REF_FOCAL_PX`): wider ones were seen as streaks in a wood looked down on.
 */
export const THIN_PX = 3;
/** Pieces a shape must have to be thinned, and pieces a thinned one has at least. */
const PIECES = 32;
const LEAST = 4;

/** Per triangle the piece it is of, numbered from 0: triangles that share a corner's place are one piece. */
export function piecesOf(s: PlantShape): { of: Uint32Array; count: number } {
  const n = s.vertices.length / 6;
  const parent = new Uint32Array(n).map((_, i) => i);
  const find = (a: number): number => {
    while (parent[a] !== a) a = parent[a] = parent[parent[a]];
    return a;
  };
  const at = new Map<string, number>();
  for (let v = 0; v < n; v++) {
    const key = `${s.vertices[v * 6]},${s.vertices[v * 6 + 1]},${s.vertices[v * 6 + 2]}`;
    const first = at.get(key);
    if (first === undefined) at.set(key, v);
    else parent[v] = find(first);
  }
  const tris = s.indices.length / 3;
  for (let t = 0; t < tris; t++) {
    const a = find(s.indices[t * 3]);
    parent[find(s.indices[t * 3 + 1])] = a;
    parent[find(s.indices[t * 3 + 2])] = a;
  }
  const number = new Map<number, number>();
  const of = new Uint32Array(tris);
  for (let t = 0; t < tris; t++) {
    const root = find(s.indices[t * 3]);
    let k = number.get(root);
    if (k === undefined) number.set(root, (k = number.size));
    of[t] = k;
  }
  return { of, count: number.size };
}

interface Piece {
  x: number;
  z: number;
  width: number;
  triangles: number[];
}

/** The pieces, each with its middle and its width across, next to each other as they stand (rows of a coarse grid, there and back). */
function standing(s: PlantShape): Piece[] {
  const { of, count } = piecesOf(s);
  const box = Array.from({ length: count }, () => [Infinity, Infinity, -Infinity, -Infinity]);
  const out: Piece[] = box.map(() => ({ x: 0, z: 0, width: 0, triangles: [] }));
  of.forEach((k, t) => {
    out[k].triangles.push(t);
    for (let c = 0; c < 3; c++) {
      const v = s.indices[t * 3 + c] * 6;
      box[k][0] = Math.min(box[k][0], s.vertices[v]);
      box[k][1] = Math.min(box[k][1], s.vertices[v + 2]);
      box[k][2] = Math.max(box[k][2], s.vertices[v]);
      box[k][3] = Math.max(box[k][3], s.vertices[v + 2]);
    }
  });
  out.forEach((p, k) => {
    p.x = (box[k][0] + box[k][2]) / 2;
    p.z = (box[k][1] + box[k][3]) / 2;
    p.width = Math.max(box[k][2] - box[k][0], box[k][3] - box[k][1]);
  });
  const x0 = Math.min(...out.map((p) => p.x));
  const side = Math.max(Math.max(...out.map((p) => p.x)) - x0, 1e-6);
  const rows = Math.max(1, Math.round(Math.sqrt(count) / 2));
  const row = (p: Piece) => Math.min(rows - 1, Math.floor(((p.x - x0) / side) * rows));
  return out.sort((a, b) => row(a) - row(b) || (row(a) % 2 ? b.z - a.z : a.z - b.z));
}

/** `s` with one of `every` pieces, each `wider` times as wide about its own middle. */
function thinned(s: PlantShape, pieces: Piece[], every: number, wider: number): PlantShape {
  const kept: { p: Piece; t: number }[] = [];
  for (let i = every >> 1; i < pieces.length; i += every) for (const t of pieces[i].triangles) kept.push({ p: pieces[i], t });
  const number = new Map<number, number>();
  const from: { v: number; p: Piece }[] = [];
  const indices = new Uint32Array(kept.length * 3);
  kept.forEach(({ p, t }, i) => {
    for (let c = 0; c < 3; c++) {
      const v = s.indices[t * 3 + c];
      let k = number.get(v);
      if (k === undefined) {
        number.set(v, (k = from.length));
        from.push({ v, p });
      }
      indices[i * 3 + c] = k;
    }
  });
  const vertices = new Float32Array(from.length * 6);
  const pick = <A extends Float32Array | Uint16Array | Int16Array>(a: A, size: number): A => {
    const out = new (a.constructor as new (n: number) => A)(from.length * size);
    from.forEach(({ v }, i) => {
      for (let q = 0; q < size; q++) out[i * size + q] = a[v * size + q];
    });
    return out;
  };
  from.forEach(({ v, p }, i) => {
    vertices.set(s.vertices.subarray(v * 6, v * 6 + 6), i * 6);
    vertices[i * 6] = p.x + (s.vertices[v * 6] - p.x) * wider;
    vertices[i * 6 + 2] = p.z + (s.vertices[v * 6 + 2] - p.z) * wider;
  });
  return {
    vertices,
    colours: pick(s.colours, 3),
    indices,
    ...(s.uvs ? { uvs: pick(s.uvs, 2) } : {}),
    ...(s.tiles ? { tiles: pick(s.tiles, 1) } : {}),
    ...(s.imageOf ? { imageOf: pick(s.imageOf, 1) } : {}),
    ...(s.bare ? { bare: true } : {}),
  };
}

/** The slope a wood's cover is measured at, 20 degrees down as from a low flight, from two sides. */
const DOWN = (20 * Math.PI) / 180;
const SIDES = [0.4, 1.97];
const CELLS = 128;

/** How much of the picture a shape fills, in cells `cell` wide of a coarse raster about its middle (`x`, `z`). */
export function coverOf(s: PlantShape, x: number, z: number, cell: number): number {
  let sum = 0;
  const seen = new Uint8Array(CELLS * CELLS);
  const at = new Float32Array((s.vertices.length / 6) * 2);
  for (const side of SIDES) {
    seen.fill(0);
    const c = Math.cos(side);
    const n = Math.sin(side);
    for (let v = 0; v < at.length / 2; v++) {
      const dx = s.vertices[v * 6] - x;
      const dz = s.vertices[v * 6 + 2] - z;
      at[v * 2] = (dx * c - dz * n) / cell + CELLS / 2;
      at[v * 2 + 1] = ((dx * n + dz * c) * Math.sin(DOWN) + s.vertices[v * 6 + 1] * Math.cos(DOWN)) / cell + CELLS / 2;
    }
    for (let t = 0; t < s.indices.length; t += 3) {
      const a = s.indices[t] * 2;
      const b = s.indices[t + 1] * 2;
      const d = s.indices[t + 2] * 2;
      const [ax, ay, bx, by, dx, dy] = [at[a], at[a + 1], at[b] - at[a], at[b + 1] - at[a + 1], at[d] - at[a], at[d + 1] - at[a + 1]];
      const area = bx * dy - dx * by;
      if (!area) continue;
      const x1 = Math.min(CELLS - 1, ax + Math.max(0, bx, dx));
      const y1 = Math.min(CELLS - 1, ay + Math.max(0, by, dy));
      for (let j = Math.max(0, Math.floor(ay + Math.min(0, by, dy))); j <= y1; j++)
        for (let i = Math.max(0, Math.floor(ax + Math.min(0, bx, dx))); i <= x1; i++) {
          const px = i + 0.5 - ax;
          const py = j + 0.5 - ay;
          const u = (px * dy - py * dx) / area;
          const w = (py * bx - px * by) / area;
          if (u >= 0 && w >= 0 && u + w <= 1) seen[j * CELLS + i] = 1;
        }
    }
    for (const q of seen) sum += q;
  }
  return sum;
}

/** `s` with one of `every` pieces, each so wide that they cover what all of `s` does (`cover`), at most `every` times; and how wide. */
function covering(s: PlantShape, pieces: Piece[], every: number, cover: (s: PlantShape) => number, goal: number): { shape: PlantShape; wider: number } {
  let low = Math.sqrt(every);
  let high = every;
  const least = thinned(s, pieces, every, low);
  if (cover(least) >= goal) return { shape: least, wider: low };
  for (let i = 0; i < 6; i++) {
    const wider = (low + high) / 2;
    if (cover(thinned(s, pieces, every, wider)) < goal) low = wider;
    else high = wider;
  }
  return { shape: thinned(s, pieces, every, high), wider: high };
}

/**
 * A kind with thinned shapes behind its last (`PlantKind.thinned` of them), or the kind itself where there is nothing
 * to thin: not a wood of trees apart, no distances to go on from, drawn as a structure. `size` is how big it is placed.
 */
export function thinKind(k: PlantKind, size: number): PlantKind {
  const last = k.lods[k.lods.length - 1];
  if (k.structure || k.thinned || k.lodDistances?.length !== k.lods.length - 1 || !k.lodDistances.length || last.glass || last.partOf) return k;
  if (last.indices.length / 3 < PIECES * 2) return k;
  const pieces = standing(last);
  if (pieces.length < PIECES) return k;
  const widths = pieces.map((p) => p.width).sort((a, b) => a - b);
  const width = widths[widths.length >> 1] * size;
  if (!(width > 0)) return k;
  const lods = [...k.lods];
  const lodDistances = [...k.lodDistances];
  let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
  let tall = 0;
  for (let v = 0; v < last.vertices.length; v += 6) {
    x0 = Math.min(x0, last.vertices[v]);
    x1 = Math.max(x1, last.vertices[v]);
    z0 = Math.min(z0, last.vertices[v + 2]);
    z1 = Math.max(z1, last.vertices[v + 2]);
    tall = Math.max(tall, Math.abs(last.vertices[v + 1]));
  }
  // Room for the block from any side, its height and trees twice as wide.
  const cell = (Math.hypot(x1 - x0, z1 - z0) + tall + widths[widths.length - 1] * 2) / CELLS;
  const cover = (s: PlantShape) => coverOf(s, (x0 + x1) / 2, (z0 + z1) / 2, cell);
  const goal = cover(last);
  for (let every = 2; pieces.length / every >= LEAST; every *= 2) {
    const { shape, wider } = covering(last, pieces, every, cover, goal);
    lods.push(shape);
    lodDistances.push(Math.max((width * wider * LOD_REF_FOCAL_PX) / THIN_PX, lodDistances[lodDistances.length - 1] * 1.1));
  }
  return lods.length > k.lods.length ? { ...k, lods, lodDistances, thinned: lods.length - k.lods.length } : k;
}
