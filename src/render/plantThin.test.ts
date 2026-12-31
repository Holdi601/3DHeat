import { describe, expect, it } from 'vitest';
import { coverOf, piecesOf, thinKind, THIN_PX } from './plantThin';
import { buildPlants, LOD_REF_FOCAL_PX, pickShape, PLANT_FLOATS, PlantPlan, plantPlacement, type PlantKind, type PlantShape } from './plants';

/** A block of `n` x `n` trees, `apart` metres from each other: each a flat blade `width` wide and 10 m tall. */
function wood(n: number, apart: number, width: number): PlantShape {
  const vertices: number[] = [];
  const colours: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i < n * n; i++) {
    const x = ((i % n) - (n - 1) / 2) * apart;
    const z = (Math.floor(i / n) - (n - 1) / 2) * apart;
    const o = i * 4;
    for (const [u, y] of [[-1, 0], [1, 0], [1, 10], [-1, 10]]) {
      vertices.push(x + (u * width) / 2, y, z, 0, 0, 1);
      colours.push(i / (n * n), 0.5, 0.2);
    }
    indices.push(o, o + 1, o + 2, o, o + 2, o + 3);
  }
  return { vertices: new Float32Array(vertices), colours: new Float32Array(colours), indices: new Uint32Array(indices) };
}

const kind = (more: Partial<PlantKind> = {}): PlantKind => ({ name: 'wood', height: 10, lods: [wood(20, 6, 3), wood(16, 6, 3)], lodDistances: [400], ...more });

const xs = (s: PlantShape) => [...s.vertices].filter((_, q) => q % 6 === 0);
/** How wide a tree of a shape is: the first blade's. */
const blade = (s: PlantShape) => Math.abs(s.vertices[s.indices[1] * 6] - s.vertices[s.indices[0] * 6]);

describe('a wood thinned out for far away', () => {
  it('counts what stands apart as pieces, triangles sharing a place as one', () => {
    const p = piecesOf(wood(3, 6, 3));
    expect(p.count).toBe(9);
    expect([...p.of]).toEqual([...Array(18)].map((_, t) => t >> 1));
    // The same with corners shared by place only, not by number.
    const w = wood(1, 6, 3);
    const loose: PlantShape = {
      vertices: new Float32Array([...w.indices].flatMap((i) => [...w.vertices.subarray(i * 6, i * 6 + 6)])),
      colours: new Float32Array(18),
      indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
    };
    expect(piecesOf(loose).count).toBe(1);
  });

  it('half the trees each time, so much wider that they cover what they did; as tall, over the same block', () => {
    const k = thinKind(kind(), 1);
    expect(k.thinned).toBe(6);
    expect(k.lods.map((l) => l.indices.length / 6)).toEqual([400, 256, 128, 64, 32, 16, 8, 4]);
    const span = Math.max(...xs(k.lods[1])) - Math.min(...xs(k.lods[1]));
    k.lods.slice(2).forEach((l, i) => {
      expect(blade(l)).toBeGreaterThanOrEqual(3 * Math.SQRT2 ** (i + 1) - 0.01);
      expect(blade(l)).toBeLessThanOrEqual(3 * 2 ** (i + 1) + 0.01);
      // Seen from low down the wood is as dense as it was (a few flat blades side by side cannot be): only twice as wide it lost a
      // third to a half.
      expect(coverOf(l, 0, 0, 1.5) / coverOf(k.lods[1], 0, 0, 1.5)).toBeGreaterThan([0.9, 0.9, 0.9, 0.6, 0.3, 0][i]);
      expect(coverOf(l, 0, 0, 1.5) / coverOf(k.lods[1], 0, 0, 1.5)).toBeLessThan(1.15);
      expect(Math.max(...[...l.vertices].filter((_, q) => q % 6 === 1))).toBe(10);
      // Spread over the block, not one corner of it.
      expect(Math.max(...xs(l)) - Math.min(...xs(l))).toBeGreaterThan(span * 0.5);
      expect(l.colours.length).toBe(l.vertices.length / 2);
    });
  });

  it('takes along the image, tile and place on it of every corner it keeps', () => {
    const own = wood(16, 6, 3);
    const n = own.vertices.length / 6;
    const s: PlantShape = { ...own, uvs: new Float32Array(n * 2).map((_, i) => i), tiles: new Uint16Array(n).map((_, i) => i >> 2) };
    const l = thinKind(kind({ lods: [wood(20, 6, 3), s] }), 1).lods[2];
    expect(l.uvs!.length).toBe((l.vertices.length / 6) * 2);
    for (let v = 0; v < l.vertices.length / 6; v++) {
      // Its tree's number says which corner it was.
      const was = l.uvs![v * 2] / 2;
      expect(l.uvs![v * 2 + 1]).toBe(was * 2 + 1);
      expect(l.tiles![v]).toBe(was >> 2);
      expect(l.colours[v * 3]).toBe(s.colours[was * 3]);
    }
  });

  it('comes in where a widened tree is THIN_PX wide, by the size it is placed at, always behind the file\'s own distances', () => {
    const k = thinKind(kind(), 1);
    k.lodDistances!.slice(1).forEach((d, i) => expect((blade(k.lods[i + 2]) * LOD_REF_FOCAL_PX) / d).toBeCloseTo(THIN_PX, 3));
    expect(thinKind(kind(), 2).lodDistances![1]).toBeCloseTo(k.lodDistances![1] * 2, 6);
    const far = thinKind(kind({ lodDistances: [1e6] }), 1).lodDistances!;
    far.forEach((d, i) => i && expect(d).toBeGreaterThan(far[i - 1]));
  });

  it('leaves alone what has nothing to thin out', () => {
    const cases = [
      kind({ structure: true }),
      kind({ lodDistances: undefined }),
      kind({ lods: [wood(20, 6, 3), wood(1, 6, 3)] }),
      kind({ lods: [wood(20, 6, 3), wood(4, 6, 3)] }),
      // One piece: every blade shares its foot with the next.
      kind({ lods: [wood(20, 6, 3), wood(16, 0, 3)] }),
    ];
    for (const k of cases) expect(thinKind(k, 1)).toBe(k);
  });

  it('near by nothing changes, further out it goes by the distance alone; a stand-in last shape keeps its rule', () => {
    const k = thinKind(kind(), 1);
    const at = k.lodDistances!;
    expect([100, 500, ...at.slice(1).map((d) => d + 1), 1e9].map((d) => pickShape(k, d, 100, -1))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 7]);
    const plain = kind({ lods: [wood(20, 6, 3), wood(18, 6, 3), wood(16, 6, 3)], lodDistances: [400, 800], standIn: true });
    const s = thinKind(plain, 1);
    for (const d of [100, 500, 900, s.lodDistances![2] * 0.95]) for (const px of [1, 10, 40, 100, 400]) expect(pickShape(s, d, px, -1)).toBe(pickShape(plain, d, px, -1));
  });

  it('a wood 20 km off is drawn for a small part of its triangles, in every quality, all its blocks still there', () => {
    const n = 40;
    const trees = new Float32Array(n * n * PLANT_FLOATS);
    for (let i = 0; i < n * n; i++) plantPlacement(trees, i * PLANT_FLOATS, ((i % n) - n / 2) * 100, 0, 20_000 + Math.floor(i / n) * 100, 1, 0);
    const p = buildPlants([kind()], trees, new Uint16Array(n * n));
    expect(p.kinds[0].thinned).toBe(6);
    // Planes that hold everything.
    const planes = new Float32Array(20).map((_, i) => (i % 4 === 3 ? 1 : 0));
    const plan = new PlantPlan();
    for (const bias of [Infinity, 2, 1, 0]) {
      plan.plan(p, planes, { camera: [0, 1500, 0], focalPx: LOD_REF_FOCAL_PX, orthoPx: 0, bias });
      expect(plan.trees).toBe(n * n);
      expect(plan.triangles).toBeLessThan((n * n * 512) / 7);
    }
  });
});
