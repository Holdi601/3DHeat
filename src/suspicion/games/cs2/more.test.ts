import { describe, expect, it } from 'vitest';
import { makeKit } from '../../kit';
import { CS2_RULES, type Cs2Extra } from './read';
import { cs2MoreSignals } from './more';
import type { MatchInput, ViewTrack } from '../../types';

const M = 0.0254;

/** One CS2-shaped player track of n ticks, with the extras the CS2 signals read. */
function match(
  n: number,
  fill: (tr: ViewTrack, i: number) => void,
  off?: (i: number) => number,
): { m: MatchInput; ex: Cs2Extra } {
  const tr: ViewTrack = {
    player: 0,
    rate: 64,
    t: new Float64Array(n),
    pos: new Float32Array(n * 3),
    yaw: new Float32Array(n),
    pitch: new Float32Array(n),
    speed: new Float32Array(n),
    airborne: new Uint8Array(n),
  };
  for (let i = 0; i < n; i++) {
    tr.t[i] = 10 + i / 64;
    fill(tr, i);
  }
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
    shots: [],
    hits: [],
    sounds: [],
    reveals: [],
    sight: null,
    rules: CS2_RULES,
    rounds: [{ n: 1, t0: 0, t1: 1e4 }],
  };
  const ex: Cs2Extra = {
    sees: new Map(),
    shotItem: new Int16Array(0),
    shotRecoil: new Float32Array(0),
    hitRaw: [],
    hasMouse: false,
    cmdOff: new Map([[0, Float32Array.from({ length: n }, (_, i) => off?.(i) ?? 0)]]),
    tick: new Map([[0, Int32Array.from({ length: n }, (_, i) => 640 + i)]]),
    utility: [],
    flashed: [],
    hitWeapon: [],
  };
  return { m, ex };
}

const signal = (id: string, m: MatchInput, ex: Cs2Extra) =>
  cs2MoreSignals(() => ex)
    .find((s) => s.id === id)!
    .observe(m, makeKit(m));

describe('CS2: movement and angle signals', () => {
  it('an auto-strafer gains nearly all air control allows every tick; nobody stands still while moving', () => {
    const { m, ex } = match(200, (tr, i) => {
      tr.airborne![i] = 1;
      tr.speed![i] = Math.sqrt((260 * M) ** 2 + i * 0.97 * (30 * M) ** 2);
      tr.pos[i * 3] = i * 0.07;
    });
    const s = signal('strafe', m, ex);
    expect(s.length).toBe(1);
    expect(s[0].value).toBeGreaterThan(0.95);
    expect(signal('fakelag', m, ex)).toEqual([]);
  });
  it('movement held back for several ticks, again and again, is fake lag', () => {
    let x = 0;
    const { m, ex } = match(400, (tr, i) => {
      tr.speed![i] = 5;
      if (i % 32 >= 5) x += (5 / 64) * (i % 32 === 5 ? 6 : 1);
      tr.pos[i * 3] = x;
    });
    const s = signal('fakelag', m, ex);
    expect(s.length).toBeGreaterThan(0);
    expect(s[0].facts?.ticks).toBeGreaterThanOrEqual(4);
  });
  it('a view the server did not give is a fake angle, but not at a round start', () => {
    const { m, ex } = match(
      400,
      () => {},
      (i) => (i > 200 && i < 220 ? 40 : 0),
    );
    expect(signal('fakeangle', m, ex).length).toBe(1);
    m.rounds = [{ n: 1, t0: 10 + 199 / 64, t1: 1e4 }];
    expect(signal('fakeangle', m, ex).length).toBe(0);
  });
});
