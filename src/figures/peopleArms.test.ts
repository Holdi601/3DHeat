import { describe, expect, it } from 'vitest';
import { ARMS_S, armCodes, armsBetween, changeAt, shotFrom } from './personActions';
import { ACTION, EMPTY_HANDS, itemAway, WEAPON, WEAPON_ARMS, WEAPON_HOLD, WEAPON_WAY, weaponParts, weaponWay } from './personRig';
import { feetAt, feetSteps, TURN_S, TWIST } from './peopleTrack';
import { trackSteps } from './personMotion';
import type { Dataset } from '../state/types';
import type { SliceJob } from '../data/slices';
import { personInstance } from '../render/gpuTracks/people';
import { gpuTrackStore } from '../render/gpuTracks/store';

function all<T>(g: SliceJob<T>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

describe('arms between two ways of holding the weapon', () => {
  const time = Float64Array.from({ length: 200 }, (_, i) => i / 100);
  const rows = { rows: Uint32Array.from(time, (_, i) => i), from: 0, to: 200 };
  /** The turn of the shoulder drawn for a pose word's progress. */
  const shoulder = ([act, p]: [number, number]) => {
    expect(act).toBe(ACTION.weapon);
    const [a, b, m] = weaponParts(Math.round(p * 63));
    return WEAPON_ARMS[a][1] + (WEAPON_ARMS[b][1] - WEAPON_ARMS[a][1]) * m;
  };
  it('go over between them, the same at a moment however it is come to', () => {
    for (const [from, to] of [[WEAPON.ready, WEAPON.ads], [WEAPON.ads, WEAPON.ready], [WEAPON.low, WEAPON.high], [WEAPON.ads, WEAPON.low]]) {
      const code = (r: number) => (r < 100 ? from : to);
      const at = (t: number) => shoulder(armsBetween(changeAt(time, rows, t, ARMS_S, code)));
      expect(at(0.9)).toBeCloseTo(WEAPON_ARMS[from][1], 6);
      expect(at(1.5)).toBeCloseTo(WEAPON_ARMS[to][1], 6);
      const back: number[] = [];
      for (let t = 1.6; t > 0.8; t -= 1 / 60) back.push(at(t));
      let most = 0;
      for (let i = 1; i < back.length; i++) most = Math.max(most, Math.abs(back[i] - back[i - 1]));
      const whole = Math.abs(WEAPON_ARMS[from][1] - WEAPON_ARMS[WEAPON.ready][1]) + Math.abs(WEAPON_ARMS[to][1] - WEAPON_ARMS[WEAPON.ready][1]);
      expect(most).toBeLessThan(0.35 * whole);
      expect(at(1.1)).toBe(at(1.1));
    }
  });
  it('put away, or with nothing in the hands, is there at once', () => {
    expect(armsBetween({ now: WEAPON.holstered, before: WEAPON.ads, share: 0.5 })).toEqual([ACTION.weapon, WEAPON.holstered / 63]);
    expect(armsBetween({ now: WEAPON.ready + EMPTY_HANDS, before: WEAPON.ready, share: 0.5 })).toEqual([ACTION.weapon, (WEAPON.ready + EMPTY_HANDS) / 63]);
  });
  it('the way keeps the item in the hands and never reads as another state', () => {
    for (const to of [WEAPON.ads, WEAPON.low, WEAPON.high])
      for (let s = 0.01; s < 1; s += 0.03) {
        const raw = weaponWay(to, s);
        expect(raw).toBeGreaterThanOrEqual(WEAPON_WAY);
        expect(raw).toBeLessThan(64);
        expect(itemAway(ACTION.weapon, raw)).toBe(false);
        const [a, b, m] = weaponParts(raw);
        expect([a, b]).toEqual([WEAPON.ready, to]);
        expect(Math.abs(m - s)).toBeLessThan(0.05);
      }
  });
  it('a shot is fired from the way the weapon is held', () => {
    for (const st of [0, WEAPON.ready, WEAPON.ads, WEAPON.low]) {
      const raw = Math.round(shotFrom(st, 0.4) * 63);
      expect(raw >> 3).toBe(st);
      expect(raw & 7).toBe(3);
    }
    expect(WEAPON_HOLD[WEAPON.ads]).toBe(0);
  });
  it('a table that says only whether they aim: at the eye, else at the ready; not said, not known', () => {
    const aiming = (data: number[]) => [{ name: 'aiming', kind: 'number', data: Float32Array.from(data) }];
    expect([...armCodes(aiming([0, 1, NaN]))!]).toEqual([WEAPON.ready, WEAPON.ads, 0]);
    // Never aims: a column nobody fills, not known.
    expect(armCodes(aiming([0, 0, 0]))).toBeNull();
    const both = [...aiming([1, 1]), { name: 'weaponState', kind: 'category', data: Uint32Array.from([0, 0]), categories: ['low_ready'] }];
    expect([...armCodes(both)!]).toEqual([WEAPON.low, WEAPON.low]);
  });
});

/** One who stands and turns `rate` rad/s from 1 s to 3 s, or walks. */
function made(rate: number, v = 0): Dataset {
  const n = 81;
  const t = Float64Array.from({ length: n }, (_, i) => i / 20);
  return {
    count: n,
    time: t,
    px: Float32Array.from(t, (x) => x * v),
    py: new Float32Array(n),
    pz: new Float32Array(n),
    yaw: Float32Array.from(t, (x) => rate * Math.max(0, Math.min(2, x - 1))),
    personId: new Uint32Array(n),
    personLabels: ['made up'],
    timeSorted: true,
    attrs: [],
    bounds: { min: [0, 0, 0], max: [4 * v + 1, 1, 1] },
  } as unknown as Dataset;
}

describe('the feet of one who stands and looks round', () => {
  it('stay, then step after; never further round than a body twists', () => {
    const d = made(1.2);
    const r = { rows: Uint32Array.from({ length: d.count }, (_, i) => i), from: 0, to: d.count };
    const path = all(trackSteps(d, null, r, 0.9));
    const steps = all(feetSteps(d, path, r));
    const out = { feet: 0, turning: 0 };
    const yaw = (t: number) => 1.2 * Math.max(0, Math.min(2, t - 1));
    const world = (t: number) => {
      feetAt(steps, t, yaw(t), out);
      return yaw(t) + out.feet;
    };
    expect(world(0.5)).toBeCloseTo(0, 5);
    expect(world(1.5)).toBeCloseTo(0, 3);
    let turned = 0;
    let last = world(0);
    for (let t = 1 / 60; t < 4; t += 1 / 60) {
      const w = world(t);
      expect(Math.abs(w - last)).toBeLessThan((2.4 * 2.2) / (TURN_S * 60));
      expect(Math.abs(out.feet)).toBeLessThan(1.61 * TWIST);
      if (out.turning > 0) turned++;
      last = w;
    }
    expect(turned).toBeGreaterThan(20);
  });
});

describe('people do not move through their stances', () => {
  it('everybody a GPU places stands and glides, the dead fall', () => {
    const s = gpuTrackStore(made(0, 1.5), { maxKeys: 1 << 12 });
    expect(s?.keysAim).toBeTruthy();
    if (!s) return;
    const pose = { key: 0, held: false, x: 0, y: 0, z: 0, vx: 1.5, vy: 0, vz: 0, f: [1, 0, 0] } as unknown as Parameters<typeof personInstance>[3];
    const [moves, still, dead] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    personInstance(s, 0, 0.02, pose, 1, NaN, moves);
    personInstance(s, 0, 0.02, pose, 1, NaN, still, 1, true);
    personInstance(s, 0, 0.02, pose, 1, 0.7, dead, 1, true);
    expect(still[0] % 256).not.toBe(moves[0] % 256);
    expect((dead[1] >> 14) & 7).toBe(ACTION.dead);
  });
});
