import { describe, expect, it } from 'vitest';
import { STANCE_MARK } from '../figures/personRig';
import { blobVertex, cornerOf, CORNERS, PEOPLE_BLOB_VS, PEOPLE_BLOB_WGSL, PERSON_STRIDE, placedPeople, VERTS_A_PERSON } from './peopleThrough';
import { shaderFunctions } from './shaderRun';

/** Columns as the renderers have them; only what tells a perspective view from an orthographic one is read. */
const PERSP = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0];
/** From above, north up: right is +x, up is -z. */
const TOP_DOWN = [0.1, 0, 0, 0, 0, 0, 0.1, 0, 0, -0.1, 0, 0, 0, 0, 0, 1];

const box = (at: number[], eye: number[], m = PERSP) => {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < VERTS_A_PERSON; v++)
    blobVertex(at, v, eye, m).forEach((x, k) => {
      lo[k] = Math.min(lo[k], x);
      hi[k] = Math.max(hi[k], x);
    });
  return { lo, hi };
};

describe('people behind walls', () => {
  it("are blobs of a person's size where they stand", () => {
    const { lo, hi } = box([10, 4, -20, 1], [10, 5, 0]);
    expect(lo[1]).toBeGreaterThan(4);
    expect(hi[1]).toBeLessThan(6);
    expect(hi[1] - lo[1]).toBeGreaterThan(1.2);
    expect(hi[0] - lo[0]).toBeGreaterThan(0.3);
    expect((hi[0] + lo[0]) / 2).toBeCloseTo(10, 2);
  });

  it('face the eye from straight above too, and are as big as the figure is drawn', () => {
    for (const m of [PERSP, TOP_DOWN]) {
      const { lo, hi } = box([0, 0, 0, 3], [0, 50, 0], m);
      expect(hi[0] - lo[0]).toBeGreaterThan(1);
      expect(hi[2] - lo[2]).toBeGreaterThan(0.5);
      expect([...lo, ...hi].every(Number.isFinite)).toBe(true);
    }
  });

  for (const lang of ['wgsl', 'glsl'] as const)
    it(`${lang}: makes the same corners as the CPU`, () => {
      for (const m of [PERSP, TOP_DOWN]) {
        const ortho = m === TOP_DOWN;
        for (const [at, eye] of [[[10, 4, -20, 1], [3, 9, 2]], [[0, 0, 0, 39.4], [0, 900, 0]]]) {
          const call = shaderFunctions(lang === 'wgsl' ? PEOPLE_BLOB_WGSL : PEOPLE_BLOB_VS, lang);
          for (let v = 0; v < VERTS_A_PERSON; v++) {
            const want = blobVertex(at, v, eye, m);
            call('blobAt', at, CORNERS[cornerOf(v)], eye, ortho, [m[0], m[4], m[8]], [m[1], m[5], m[9]]).forEach((x: number, k: number) => expect(Math.abs(x - want[k]), `${v}`).toBeLessThan(1e-3 * at[3]));
          }
        }
      }
    });

  it('among placed units: every living person, however many, no wreck and no vehicle', () => {
    const n = 3000;
    const data = new Float32Array(n * 16);
    for (let i = 0; i < n; i++) data.set([i, 1, 2, 1.5, 1, 0, 0, 0.9, i % 10 === 3 ? 0 : STANCE_MARK + 5, 1, 0, 0, i % 10 === 7 ? -0.2 : 0.2, i % 10 === 7 ? -0.2 : 0, 0.4, 0], i * 16);
    const out = new Float32Array((n + 1) * PERSON_STRIDE);
    expect(placedPeople(data, n, 16, [100, 0, 0], out, 1)).toBe(1 + (n * 8) / 10);
    expect([...out.subarray(8, 16)].map((x) => +x.toFixed(3))).toEqual([100, 1, 2, 1.5, 0.2, 0, 0.4, 0.9]);
  });
});
