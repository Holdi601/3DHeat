import { describe, expect, it } from 'vitest';
import { heldItems } from './heldItems';
import { MESH_STRIDE, meshOf } from './instances';
import { gripOf, itemFigure } from './itemFigure';
import type { Template } from './kit';
import { ACTION, gaitWord, LIMB, personArticulate, poseWord, stanceWord, WEAPON, type PersonRig } from './personRig';
import type { Dataset } from '../state/types';

/** A made-up person's joints in an A pose, 1.8 m tall, feet at 0. */
const both = (n: string, x: number, y: number, z: number) => ({ [`${n}_l`]: [x, y, -z], [`${n}_r`]: [x, y, z] });
const rig = {
  armed: false,
  pose: 'apose',
  points: { pelvis: [0, 0.98, 0], spine: [0, 1.15, 0], neck: [0, 1.52, 0], head: [0, 1.65, 0], ...both('hip', 0, 0.95, 0.09), ...both('knee', 0, 0.5, 0.1), ...both('ankle', 0, 0.09, 0.11), ...both('shoulder', 0, 1.44, 0.19), ...both('elbow', 0, 1.24, 0.38), ...both('wrist', 0.03, 1.05, 0.55) },
} as unknown as PersonRig;
const box = (min: number[], max: number[]): Float32Array => {
  const out: number[] = [];
  for (let i = 0; i < 12; i++) for (let k = 0; k < 3; k++) out.push(...[0, 1, 2].map((a) => ((i * 7 + k * (a + 1)) >> a & 1 ? max[a] : min[a])), 0.3, 0.3, 0.3, 1);
  return Float32Array.from(out);
};
const template = (min: number[], max: number[], more: Partial<Template> = {}) => ({ team: new Float32Array(0), fixed: box(min, max), min, max, anchor: 'ground', triangles: 12, ...more }) as unknown as Template;
const person = template([-0.2, 0, -0.6], [0.2, 1.8, 0.6], { rig });
const rifle = template([-0.3, -0.1, -0.03], [0.6, 0.1, 0.03]);

/** The item's middle, and the right hand (a point on the forearm), in a pose. */
function posed(t: Template, B: number, C: number) {
  const m = meshOf(itemFigure(person, t)!);
  const out = [0, 0, 0];
  const sum = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < m.count; i++) {
    const o = i * MESH_STRIDE;
    if (Math.floor(m.data[o + 19] + 0.0005) !== LIMB.item) continue;
    personArticulate(m.data, o, m.data[o], m.data[o + 1], m.data[o + 2], gaitWord(0, 0), B, C, true, 0, out);
    for (let k = 0; k < 3; k++) sum[k] += out[k];
    n++;
  }
  return sum.map((x) => x / n);
}

describe('an item in the hands as a figure of its own', () => {
  it('is held by its origin where that is on it, else where a long gun has its grip', () => {
    expect(gripOf(rifle)).toEqual([0, 0, 0]);
    const g = gripOf({ min: [0.04, 0.1, -0.05], max: [0.94, 0.4, 0.05] });
    expect(g[0]).toBeCloseTo(0.31, 5);
    expect(g[1]).toBeCloseTo(0.235, 5);
  });
  it('one build a size of person, none for one with no free hands', () => {
    const a = itemFigure(person, rifle);
    expect(a).not.toBeNull();
    expect(itemFigure({ ...person }, rifle)).toBe(a);
    expect(itemFigure({ ...person, rig: { ...rig, armed: true } }, rifle)).toBeNull();
    expect(itemFigure({ ...person, rig: undefined }, rifle)).toBeNull();
  });
  it('before the chest at the ready, higher at the eye, lower pointed down, down with a crouch, up with the aim, gone when put away', () => {
    const w = (c: number, aim = 0) => poseWord(0, 0, aim, ACTION.weapon, c / 63);
    const ready = posed(rifle, w(WEAPON.ready), 0);
    expect(ready[0]).toBeGreaterThan(0.25);
    expect(ready[1]).toBeGreaterThan(1.1);
    expect(ready[1]).toBeLessThan(1.6);
    expect(posed(rifle, w(WEAPON.ads), 0)[1]).toBeGreaterThan(ready[1] + 0.08);
    expect(posed(rifle, w(WEAPON.low), 0)[1]).toBeLessThan(ready[1] - 0.1);
    expect(posed(rifle, w(WEAPON.ready), stanceWord(1, false, 0, 0))[1]).toBeLessThan(ready[1] - 0.2);
    expect(posed(rifle, w(WEAPON.ready, 0.5), 0)[1]).toBeGreaterThan(ready[1] + 0.1);
    const m = meshOf(itemFigure(person, rifle)!);
    const out = [0, 0, 0];
    const at = new Set<string>();
    for (let i = 3; i < m.count; i++) {
      const o = i * MESH_STRIDE;
      if (Math.floor(m.data[o + 19] + 0.0005) !== LIMB.item) continue;
      personArticulate(m.data, o, m.data[o], m.data[o + 1], m.data[o + 2], 0, w(WEAPON.holstered), 0, true, 0, out);
      at.add(out.map((x) => x.toFixed(4)).join());
    }
    expect(at.size).toBe(1);
  });
  it('the item of each row, none where the pack has it not', () => {
    const attrs = [{ name: 'weapon', kind: 'category', categories: ['AK-47', 'Knife', 'Rock', ''], data: Uint32Array.from([0, 1, 2, 3, 0]) }] as unknown as Dataset['attrs'];
    const items = [{ id: 'AK-47', names: ['weapon_ak47'], model: 'ak' }, { id: 'Knife', names: [], model: 'kn' }] as unknown as Parameters<typeof heldItems>[1];
    const h = heldItems({ attrs, personId: new Uint32Array(5), persons: 1 }, items)!;
    expect([0, 1, 2, 3, 4].map(h.at)).toEqual(['ak', 'kn', '', '', 'ak']);
  });
});
