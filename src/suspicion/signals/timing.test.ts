import { describe, expect, it } from 'vitest';
import { makeKit } from '../kit';
import { SYNTH_RULES } from '../synth';
import type { MatchInput, Observation, ShotEvent, ViewTrack } from '../types';
import { degreesPerCount, TIMING_SIGNALS } from './timing';

const RATE = 64;

/** A shooter at the origin, an enemy 20 m ahead, a third behind a wall to the side; views and places from functions of the sample. */
function scene(n: number, view: (i: number) => number, enemyY: (i: number) => number, more: Partial<MatchInput> = {}): MatchInput {
  const track = (player: number, x: number, y: (i: number) => number, yaw: (i: number) => number): ViewTrack => {
    const tr: ViewTrack = { player, rate: RATE, t: new Float64Array(n), pos: new Float32Array(n * 3), yaw: new Float32Array(n), pitch: new Float32Array(n) };
    for (let i = 0; i < n; i++) {
      tr.t[i] = i / RATE;
      tr.pos.set([x, y(i), 1.6], i * 3);
      tr.yaw[i] = yaw(i);
    }
    return tr;
  };
  return {
    game: 'made-up', match: 'm', map: 'm', source: 'm',
    players: [{ key: 'a', name: 'A', team: 0 }, { key: 'b', name: 'B', team: 1 }, { key: 'c', name: 'C', team: 1 }],
    tracks: [track(0, 0, () => 0, view), track(1, 20, enemyY, () => 180), track(2, 10, () => 10, () => 180)],
    weapons: [], shots: [], hits: [], sounds: [], reveals: [],
    sight: { clear: (o, _i, t) => !(o === 2 || t === 2) },
    rules: SYNTH_RULES,
    ...more,
  };
}
const run = (id: string, m: MatchInput): Observation[] => TIMING_SIGNALS.find((s) => s.id === id)!.observe(m, makeKit(m));

describe('timing signals', () => {
  // The enemy walks across a still crosshair at 5 m/s: on it (0.2 m to each side) from sample 98.
  const walk = (i: number) => -8 + (i / RATE) * 5;
  const first = Math.ceil(((8 - 0.2) / 5) * RATE);
  const shoot = (ticks: number): ShotEvent[] => [{ t: (first + ticks) / RATE, player: 0 }];
  it('counts a shot in the first three ticks of the crosshair meeting an enemy, not one before or after', () => {
    const at = (ticks: number) => run('enter', scene(250, () => 0, walk, { shots: shoot(ticks) })).map((o) => o.value);
    expect(at(1)).toEqual([1]);
    expect(at(-6)).toEqual([0]);
    expect(at(5)).toEqual([0]);
  });
  it('says nothing about a shot at an enemy the crosshair was on all along, or without line of sight', () => {
    expect(run('enter', scene(250, () => 0, () => 0, { shots: [{ t: 2, player: 0 }] }))).toEqual([]);
    expect(run('enter', scene(250, () => 0, walk, { shots: shoot(1), sight: null }))).toEqual([]);
  });

  it('after a kill, going to a hidden enemy counts; staying does not; one a sound gave away is no chance at all', () => {
    const kill = [{ t: 1, attacker: 0, victim: 1, kill: true }];
    // C stands at 45 degrees behind a wall. The view swings there within 0.2 s of the kill.
    const swing = (i: number) => Math.min(45, Math.max(0, (i / RATE - 1.05) * 300));
    const hits = kill as MatchInput['hits'];
    expect(run('nexthidden', scene(250, swing, () => 0, { hits })).map((o) => [o.value, o.target])).toEqual([[1, 2]]);
    expect(run('nexthidden', scene(250, () => 0, () => 0, { hits })).map((o) => o.value)).toEqual([0]);
    const step = { t: 0.9, player: 2, pos: [10, 10, 0] as [number, number, number], kind: 'step' as const, radius: 25 };
    expect(run('nexthidden', scene(250, swing, () => 0, { hits, sounds: [step] }))).toEqual([]);
  });

  it('a view that turns further toward an enemy than the mouse moved it counts; the mouse alone does not', () => {
    // The hand swings the view to and fro; the enemy stands 4 degrees to the left of where it starts each window.
    const n = RATE * 40;
    const hand = (i: number) => 6 * Math.sin(i / 9);
    const build = (help: number) => {
      const m = scene(n, hand, () => 1.4);
      const tr = m.tracks[0];
      tr.mouseX = new Int16Array(n);
      let off = 0;
      for (let i = 1; i < n; i++) {
        tr.mouseX[i] = Math.round(-(hand(i) - hand(i - 1)) / 0.02);
        const gap = 4 - (hand(i) + off);
        off += Math.abs(gap) < 8 ? gap * help : 0;
        tr.yaw[i] = tr.yaw[i - 1] - tr.mouseX[i] * 0.02 + (Math.abs(gap) < 8 ? gap * help : 0);
      }
      return m;
    };
    const fair = build(0);
    expect(degreesPerCount(fair.tracks[0])).toBeCloseTo(0.02, 3);
    const share = (m: MatchInput) => {
      const o = run('pull', m);
      expect(o.length).toBeGreaterThan(20);
      return o.reduce((s, x) => s + x.value, 0) / o.length;
    };
    expect(share(fair)).toBe(0);
    expect(share(build(0.05))).toBeGreaterThan(0.5);
  });
});
