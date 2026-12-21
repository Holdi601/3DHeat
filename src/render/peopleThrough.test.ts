import { describe, expect, it } from 'vitest';
import { peopleTriangles, VERTS_A_PERSON } from './peopleThrough';

const one = (x: number, y: number, z: number, scale = 1) => [x, y, z, scale, 0.2, 0.4, 1, 1];
const box = (d: Float32Array, from: number, n: number) => {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = from; i < from + n; i++)
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], d[i * 7 + k]);
      hi[k] = Math.max(hi[k], d[i * 7 + k]);
    }
  return { lo, hi };
};

describe('people behind walls', () => {
  it("draws each as a blob of a person's size in their team's colour, where they stand", () => {
    const { data, count } = peopleTriangles(Float32Array.from(one(10, 4, -20)), 1, [10, 5, 0], [0, 0, -1], false, new Float32Array(0));
    expect(count).toBe(VERTS_A_PERSON);
    const { lo, hi } = box(data, 0, count);
    expect(lo[1]).toBeGreaterThan(4);
    expect(hi[1]).toBeLessThan(6);
    expect(hi[1] - lo[1]).toBeGreaterThan(1.2);
    expect(hi[0] - lo[0]).toBeGreaterThan(0.3);
    expect((hi[0] + lo[0]) / 2).toBeCloseTo(10, 2);
    expect([...data.subarray(3, 6)].map((v) => +v.toFixed(3))).toEqual([0.2, 0.4, 1]);
    expect(data[6]).toBeGreaterThan(0.3);
  });

  it('faces the eye from straight above too, and is as big as the figure is drawn', () => {
    const { data, count } = peopleTriangles(Float32Array.from(one(0, 0, 0, 3)), 1, [0, 50, 0], [0, -1, 0], false, new Float32Array(0));
    const { lo, hi } = box(data, 0, count);
    expect(hi[0] - lo[0]).toBeGreaterThan(1);
    expect(hi[2] - lo[2]).toBeGreaterThan(0.5);
    expect([...data.subarray(0, count * 7)].every(Number.isFinite)).toBe(true);
  });

  it('keeps what is already in the array before them, and draws every one of 1,600 people (160 matches together)', () => {
    const base = new Float32Array(14).fill(7);
    const many = Float32Array.from(Array.from({ length: 1600 }, (_, i) => one(i, 0, 0)).flat());
    const out = peopleTriangles(many, 1600, [0, 0, 9], [0, 0, -1], true, base, 2);
    expect(out.count).toBe(2 + 1600 * VERTS_A_PERSON);
    // Each where it is: the last as well as the first.
    const mid = (i: number) => {
      let x = 0;
      for (let v = 0; v < VERTS_A_PERSON; v++) x += out.data[(2 + i * VERTS_A_PERSON + v) * 7];
      return x / VERTS_A_PERSON;
    };
    for (const i of [0, 255, 256, 1599]) expect(Math.abs(mid(i) - i)).toBeLessThan(0.3);
    expect([...out.data.subarray(0, 14)].every((v) => v === 7)).toBe(true);
  });
  it('leaves out who is wholly behind the eye, and nobody else', () => {
    const people = Float32Array.from([...one(0, 0, -20), ...one(0, 0, 20), ...one(3, 0, 0.5), ...one(0, 0, -400)]);
    expect(peopleTriangles(people, 4, [0, 1, 0], [0, 0, -1], false, new Float32Array(0)).count).toBe(3 * VERTS_A_PERSON);
  });
});
