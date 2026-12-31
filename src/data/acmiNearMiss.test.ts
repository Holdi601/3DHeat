import { describe, expect, it } from 'vitest';
import { AcmiEventFinder } from './acmiEvents';
import { AcmiNearMissFinder, bodyOf, type AcmiMiss } from './acmiNearMiss';
import scenes from './acmiNearMiss.fixture.json';

type P = [number, number, number];
interface O {
  key: string;
  type: string;
  team: string;
  /** Its samples: time and place. */
  at: [number, P][];
  removed?: number;
  by?: string;
}

/** Both finders over made-up objects, as tools/acmi-to-parquet.mjs runs them: frame by frame, removals first. */
function run(objects: O[]) {
  const rows: AcmiMiss<string, string>[] = [];
  const hits: string[] = [];
  const near = new AcmiNearMissFinder<string, string>((m) => rows.push(m));
  const ev = new AcmiEventFinder<string, null, string>((e) => {
    if (e.kind === 'hit') {
      hits.push(`${e.weapon}>${e.target}`);
      near.hit(e.weapon!, e.target!);
    }
  }, { named: true });
  const all = objects.flatMap((o) => [...o.at.map(([t, p]) => ({ t, o, p: p as P | null })), ...(o.removed !== undefined ? [{ t: o.removed, o, p: null as P | null }] : [])]).sort((a, b) => a.t - b.t || (a.p === null ? 1 : 0) - (b.p === null ? 1 : 0));
  for (const { t, o, p } of all) {
    if (!p) {
      ev.removed(o.key, null, t);
      near.removed(o.key, t);
    } else {
      ev.sample(o.key, null, t, ...p, o.type, o.key, o.by ?? null);
      near.sample(o.key, t, ...p, o.type, o.team, o.key, { head: 0, pitch: 0, roll: 0 }, o.by ?? '', null);
    }
  }
  ev.finish();
  near.finish();
  return { rows, hits, counts: near.counts };
}

const still = (key: string, type: string, team: string, p: P): O => ({ key, type, team, at: [0, 1, 2, 3, 4, 5].map((t) => [t, p]) });
const TANK = 'Ground+Heavy+Armor+Vehicle+Tank';
const PLANE = 'Air+FixedWing';
const SHELL = 'Projectile+Shell';
/** A shell from `a`, `v` metres a second, sampled every quarter second `n` times, then gone. */
const shell = (key: string, a: P, v: P, n: number, o: { cut?: number; gone?: number; team?: string; type?: string } = {}): O => {
  const at: [number, P][] = [];
  for (let i = 0; i < n; i++) at.push([1 + i * 0.25, [a[0] + v[0] * i * 0.25, a[1] + v[1] * i * 0.25, a[2] + v[2] * i * 0.25]]);
  const t = 1 + (n - 1) * 0.25;
  if (o.cut !== undefined) {
    // Its end: part of a step on, written in the frame it is removed in.
    const s = (n - 1) * 0.25 + 0.25 * o.cut;
    at.push([t + 0.25, [a[0] + v[0] * s, a[1] + v[1] * s, a[2] + v[2] * s]]);
    return { key, type: o.type ?? SHELL, team: o.team ?? 'red', at, removed: t + 0.25, by: 'gun' };
  }
  return { key, type: o.type ?? SHELL, team: o.team ?? 'red', at, removed: t + (o.gone ?? 0.25), by: 'gun' };
};

describe('near misses of a Tacview recording', () => {
  it('finds the box of what can be missed, none for statics and airfields', () => {
    expect(bodyOf(PLANE)!.hw).toBe(6);
    expect(bodyOf('Sea+Watercraft+AircraftCarrier')!.hl).toBeGreaterThan(100);
    expect(bodyOf('Ground+Light+Human+Infantry')!.top).toBe(1.8);
    for (const t of ['Ground+Static+Building', 'Ground+Static+Aerodrome', 'Weapon+Missile', 'Navaid+Static+Bullseye', 'Misc+Decoy+Flare']) expect(bodyOf(t)).toBeNull();
  });

  it('measures a shell past a flying aircraft against where it was then, and the bystander beside it', () => {
    const { rows, hits } = run([
      // Flying east at 200 m/s; the shell crosses its way 20 m over its point at 2.5 s.
      { key: 'plane', type: PLANE, team: 'blue', at: [0, 1, 2, 3, 4, 5].map((t) => [t, [200 * t, 0, 1000] as P]) },
      still('low', TANK, 'blue', [500, 30, 980]),
      still('own', TANK, 'red', [500, 0, 1010]),
      shell('s', [500, -900, 1020], [0, 600, 0], 12, { gone: 0.25 }),
    ]);
    expect(hits).toEqual([]);
    const p = rows.find((r) => r.victim === 'plane')!;
    expect(p.miss.kind).toBe('over');
    expect(p.miss.distance).toBeCloseTo(17.5, 1);
    expect(p.miss.up).toBeCloseTo(19.5, 1);
    expect(p.t).toBeCloseTo(2.5, 1);
    expect(p.at[0]).toBeCloseTo(500, -1);
    expect(p).toMatchObject({ role: 'target', calc: false, shooter: 'gun' });
    expect(p.close![2]).toBeCloseTo(1020);
    expect(p.near).toBe(1);
    // The tank 37.4 m under it: a bystander. Its own side: nothing.
    expect(rows.find((r) => r.victim === 'low')).toMatchObject({ role: 'bystander' });
    expect(rows.some((r) => r.victim === 'own')).toBe(false);
  });

  it('calls a shell whose end is written short of the tank a short one, no hit', () => {
    // Comes down 8 m before the tank's middle, 4.5 m from its edge.
    const v: P = [0, 400, -40];
    const { rows, hits } = run([still('tank', TANK, 'blue', [0, 0, 100]), shell('s', [0, -458, 145], v, 5, { cut: 0.5 })]);
    expect(hits).toEqual([]);
    expect(rows).toHaveLength(1);
    const r = rows[0];
    expect(r.miss.kind).toBe('short');
    expect(r.miss.distance).toBeCloseTo(4.5);
    expect(r.miss.passUp).toBeCloseTo(-2.1);
    expect(r.impact![1]).toBeCloseTo(-8);
    expect([r.calc, r.unchecked]).toEqual([false, false]);
  });

  it('gives a hit no near miss of the one it struck', () => {
    const { rows, hits } = run([still('tank', TANK, 'blue', [0, 0, 100]), still('near', TANK, 'blue', [20, 0, 100]), shell('s', [0, -450, 101], [0, 400, 0], 5)]);
    expect(hits).toEqual(['s>tank']);
    expect(rows.map((r) => [r.victim, r.role])).toEqual([['near', 'bystander']]);
  });

  it('carries a bomb to the ground beside its target, worked out', () => {
    const { rows, hits } = run([
      still('tank', TANK, 'blue', [0, 0, 0]),
      { key: 'b', type: 'Weapon+Bomb', team: 'red', by: 'gun', at: [1, 1.25, 1.5, 1.75].map((t) => [t, [60, -100 + 100 * (t - 1), 250 - 300 * (t - 1)] as P]), removed: 2 },
    ]);
    expect(hits).toEqual([]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ calc: true, unchecked: true });
    expect(rows[0].miss.kind).toBe('beside');
    expect(rows[0].miss.distance).toBeGreaterThan(55);
    expect(rows[0].impact![2]).toBeCloseTo(0);
  });

  it('calls a shell gone before the unit without its end written stopped by something else', () => {
    // Gone 100 m or less after its last sample, 80 m before the plane's track, too high for a hit.
    const { rows } = run([still('tank', TANK, 'blue', [0, 0, 0]), shell('s', [0, -480, 20], [0, 400, 0], 5)]);
    expect(rows).toHaveLength(1);
    expect(rows[0].miss.kind).toBe('cover');
    expect(rows[0].miss.distance).toBeCloseTo(17.4);
    expect(rows[0]).toMatchObject({ calc: true, unchecked: false, impact: null });
  });

  it('groups one gun’s shells at one unit without a pause, and starts anew after one', () => {
    const later = (o: O, d: number): O => ({ ...o, at: o.at.map(([t, p]) => [t + d, p]), removed: o.removed! + d });
    const s = (k: string) => shell(k, [0, -700, 20], [0, 600, 0], 9);
    const { rows } = run([still('tank', TANK, 'blue', [0, 0, 0]), s('a'), later(s('b'), 0.25), later(s('c'), 2.25)]);
    expect(rows).toHaveLength(3);
    expect(rows[0].burst).toBe(rows[1].burst);
    expect(rows[2].burst).not.toBe(rows[0].burst);
  });
});

describe('the sim recorders\' own finder', () => {
  // tools/extractor-kit/check/heat3d_simnear.py writes the same rows: its scenes and their numbers (tests/test_heat3d_simnear.py).
  it('gives the same rows for the same scenes', () => {
    const num = (v: number) => (Number.isNaN(v) ? null : v);
    for (const s of scenes as unknown as { steps: (string | number)[][]; rows: (string | number | null)[][] }[]) {
      const rows: (string | number | null)[][] = [];
      const near = new AcmiNearMissFinder<string, string>((m) =>
        rows.push([m.victim, m.miss.kind, m.role, m.calc ? 1 : 0, m.unchecked ? 1 : 0, m.burst, ...[m.t, m.near, m.miss.distance, m.miss.right, m.miss.up, m.miss.fwd, m.miss.passUp, ...m.at, ...(m.close ?? []), ...(m.impact ?? [])].map(num)]));
      for (const q of s.steps) {
        const [key, t] = q as [string, number];
        if (q.length === 2) near.removed(key, t);
        else {
          const [x, y, z, type, team, head, pitch, roll] = q.slice(2) as [number, number, number, string, string, number, number, number];
          near.sample(key, t, x, y, z, type, team, key, { head, pitch, roll }, 'gun', null);
        }
      }
      near.finish();
      expect(rows.length).toBe(s.rows.length);
      rows.forEach((r, i) => r.forEach((v, k) => (typeof v === 'number' ? expect(v).toBeCloseTo(s.rows[i][k] as number, 3) : expect(v).toBe(s.rows[i][k]))));
    }
  });
});
