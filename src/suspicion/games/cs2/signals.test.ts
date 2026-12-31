import { expect, it } from 'vitest';
import { makeKit } from '../../kit';
import type { MatchInput, ViewTrack } from '../../types';
import { CS2_RULES } from './read';
import { cs2Signals } from './signals';

it('a bullet the hit on the shooter threw off is no silent aim; the same one without a hit is', () => {
  const n = 200;
  const tr: ViewTrack = {
    player: 0,
    rate: 64,
    t: Float64Array.from({ length: n }, (_, i) => 10 + i / 64),
    pos: new Float32Array(n * 3),
    yaw: new Float32Array(n),
    pitch: new Float32Array(n),
    punchYaw: new Float32Array(n),
    punchPitch: new Float32Array(n),
  };
  const shot = (tick: number, pitch: number) => ({ t: 10 + tick / 64, player: 0, yaw: 0, pitch });
  const hit = (tick: number, attacker: number, victim: number) => ({ t: 10 + tick / 64, attacker, victim, damage: 30 });
  const m: MatchInput = {
    game: 'cs2',
    match: 'm',
    map: 'de_test',
    source: 'm',
    players: [
      { key: 'a', name: 'a', team: 0 },
      { key: 'b', name: 'b', team: 1 },
    ],
    tracks: [tr],
    weapons: [],
    // On the view; 2 ticks after a hit on the shooter; long after it; right after a hit the shooter dealt.
    shots: [shot(10, 0), shot(52, 60), shot(90, 12), shot(152, 9)],
    hits: [hit(50, 1, 0), hit(150, 0, 1)],
    sounds: [],
    reveals: [],
    sight: null,
    rules: CS2_RULES,
    rounds: [{ n: 1, t0: 0, t1: 1e4 }],
  };
  const silent = cs2Signals(() => undefined).find((s) => s.id === 'silent')!;
  expect(silent.observe(m, makeKit(m)).map((o) => Math.round(o.value!))).toEqual([0, 12, 9]);
});

it('the three bullets of a burst are no quicker gun; more of them so close are', () => {
  const shots = (item: number, ticks: number[]) => {
    const m = { shots: ticks.map((k) => ({ t: 10 + k / 64, player: 0 })) } as unknown as MatchInput;
    const rof = cs2Signals(() => ({ shotItem: ticks.map(() => item) }) as never).find((s) => s.id === 'rof')!;
    return rof.observe(m, null as never).length;
  };
  // A Glock's bursts (0.05 s between its bullets, half a second to the next), a FAMAS's, then the same held on.
  expect(shots(4, [0, 3, 6, 38, 41, 44])).toBe(0);
  expect(shots(10, [0, 3, 6, 41, 44, 47])).toBe(0);
  expect(shots(4, [0, 3, 6, 9, 12])).toBeGreaterThan(0);
  // An AK has no bursts.
  expect(shots(7, [0, 3, 6])).toBe(1);
});
