/** Several matches loaded together run on one clock: a person in two of them has a path in each. */
import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { emptySample, MotionModel, MotionRefiner } from './motion';

type Row = { t: number; p: number; m: number; x: number; ev?: string };

/** Ada (0) and Ben (1) in both matches: Ada drives on in the first, stands far off in the second. */
function rowsOfBoth(): Row[] {
  const rows: Row[] = [];
  for (let t = 0; t <= 60; t++) rows.push({ t, p: 0, m: 0, x: 10 * t }, { t, p: 1, m: 0, x: -5 * t });
  for (let t = 0; t <= 20; t++) rows.push({ t: t + 0.5, p: 0, m: 1, x: 5000 }, { t: t + 0.5, p: 1, m: 1, x: 7000 - 20 * t });
  // Ben fires from out of sight in the second match, long after he was last seen there.
  rows.push({ t: 40, p: 1, m: 1, x: 0, ev: 'shot' });
  return rows.sort((a, b) => a.t - b.t);
}

function table(rows: Row[], matches = 2): Dataset {
  const n = rows.length;
  const events = ['position', 'shot'];
  return {
    id: `mm${Math.random()}`,
    name: 'mm',
    count: n,
    px: Float32Array.from(rows, (r) => r.x),
    py: new Float32Array(n),
    pz: new Float32Array(n),
    time: Float64Array.from(rows, (r) => r.t),
    personId: Uint32Array.from(rows, (r) => r.p),
    personLabels: ['Ada', 'Ben'],
    personShared: null,
    personTeam: null,
    sessionId: matches > 1 ? Uint32Array.from(rows, (r) => r.m) : null,
    sessionLabels: matches > 1 ? ['one', 'two'] : [],
    lifetime: null,
    yaw: Float32Array.from(rows, (r) => r.m),
    pitch: null,
    bounds: { minX: -5000, minY: 0, minZ: 0, maxX: 7000, maxY: 1, maxZ: 1 },
    timeRange: [0, 60],
    attrs: [{ name: 'event', kind: 'category', categories: events, data: Uint8Array.from(rows, (r) => events.indexOf(r.ev ?? 'position')), min: 0, max: 1 }],
    warnings: [],
  } as unknown as Dataset;
}

/** The boxes left of `row`, and where they stand. */
function drawn(d: Dataset, row: number, t: number, session: number): number[] {
  const cubes = new Float32Array(16);
  cubes[0] = d.px[row];
  const r = new MotionRefiner();
  r.refine(d, cubes, 16, 1, Int32Array.of(row), t, session);
  return r.count ? [cubes[0]] : [];
}

describe('two matches with the same people in them', () => {
  const both = rowsOfBoth();
  const d = table(both);
  const m = new MotionModel(d);
  const alone = [0, 1].map((k) => {
    const one = table(both.filter((r) => r.m === k), 1);
    return { d: one, m: new MotionModel(one) };
  });

  it('move as each match alone would', () => {
    const s = emptySample();
    const w = emptySample();
    for (const k of [0, 1])
      for (const p of [0, 1])
        for (let t = 1.2; t < 70; t += 1.7) {
          expect(alone[k].m.at(p, t, -1, w)).toBe(true);
          expect(m.at(p, t, k, s)).toBe(true);
          expect({ ...s, q: [...s.q] }).toEqual({ ...w, q: [...w.q] });
        }
  });

  it('are out of sight in the one, not in the other', () => {
    for (const t of [10, 19, 30, 39, 41, 55])
      for (const p of [0, 1]) {
        expect(m.fadeAt(m.trackIn(p, 0), t)).toBe(1);
        expect(m.fadeAt(m.trackIn(p, 1), t)).toBe(alone[1].m.fadeAt(p, t));
      }
    // Ben's last place in the second match, once he is heard of after it.
    expect(m.unseenKnot(m.trackIn(1, 1), 50)).toBeGreaterThanOrEqual(0);
    expect(m.unseenKnot(m.trackIn(1, 0), 50)).toBe(-1);
  });

  it('are drawn from the row of their own match', () => {
    const row = (p: number, k: number, t: number) => both.reduce((at, r, i) => (r.p === p && r.m === k && r.t <= t ? i : at), -1);
    expect(drawn(d, row(0, 0, 10.2), 10.25, 0)[0]).toBeCloseTo(102.5, 3);
    expect(drawn(d, row(0, 1, 10.6), 10.6, 1)).toEqual([5000]);
    // Every match at once: the box's own.
    expect(drawn(d, row(0, 0, 10.2), 10.25, -1)[0]).toBeCloseTo(102.5, 3);
    // Ben faded out in the second match while he goes on in the first.
    expect(drawn(d, row(1, 1, 45), 45, 1)).toEqual([]);
    expect(drawn(d, row(1, 0, 45), 45, 0)).toEqual([-225]);
  });

  it('have one track each where nobody plays in both', () => {
    const one = alone[0].m;
    expect([...one.who]).toEqual([0, 1]);
    expect([one.trackIn(1, 0), one.trackOfRow(1)]).toEqual([1, 1]);
    expect(m.who.length).toBe(4);
  });
});
