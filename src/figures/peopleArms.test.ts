import { describe, expect, it } from 'vitest';
import { actionAt, actionsOf, climbColumn, ARMS_S, armCodes, armsBetween, changeAt, letGo, shotFrom, SLASHES, swingArms, THROW_S, THROWS } from './personActions';
import { ACTION, climbArms, climbPhase, CLIMB_TURN, EMPTY_HANDS, itemAway, SWING, swingTurn, WEAPON, WEAPON_HOLD, WEAPON_WAY, weaponParts, weaponWay } from './personRig';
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
  /** How far the weapon is turned and brought to the eye, for a pose word's progress. */
  const of = (state: number) => WEAPON_HOLD[state] + (state === WEAPON.ads ? 0.3 : 0);
  const shoulder = ([act, p]: [number, number]) => {
    expect(act).toBe(ACTION.weapon);
    const [a, b, m] = weaponParts(Math.round(p * 63));
    return of(a) + (of(b) - of(a)) * m;
  };
  it('go over between them, the same at a moment however it is come to', () => {
    for (const [from, to] of [[WEAPON.ready, WEAPON.ads], [WEAPON.ads, WEAPON.ready], [WEAPON.low, WEAPON.high], [WEAPON.ads, WEAPON.low]]) {
      const code = (r: number) => (r < 100 ? from : to);
      const at = (t: number) => shoulder(armsBetween(changeAt(time, rows, t, ARMS_S, code)));
      expect(at(0.9)).toBeCloseTo(of(from), 6);
      expect(at(1.5)).toBeCloseTo(of(to), 6);
      const back: number[] = [];
      for (let t = 1.6; t > 0.8; t -= 1 / 60) back.push(at(t));
      let most = 0;
      for (let i = 1; i < back.length; i++) most = Math.max(most, Math.abs(back[i] - back[i - 1]));
      const whole = Math.abs(of(from) - of(WEAPON.ready)) + Math.abs(of(to) - of(WEAPON.ready));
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

describe('ladders', () => {
  const num = (name: string, data: number[]) => ({ name, kind: 'number', data: Float32Array.from(data) });
  it('are read from a flag or a movement type; a row that does not say keeps what its person did', () => {
    expect(Array.from(climbColumn([num('moveType', [2, 9, NaN, 9, 2, NaN])], new Uint32Array([0, 0, 0, 1, 0, 1]), 2)!)).toEqual([0, 1, 1, 1, 0, 1]);
    expect(climbColumn([num('moveType', [2, 2, NaN])])).toBeNull();
    expect(Array.from(climbColumn([num('climbing', [0, 1])])!)).toEqual([0, 1]);
    expect(Array.from(climbColumn([{ name: 'moveType', kind: 'category', data: Uint32Array.from([0, 1, 2]), categories: ['walk', 'MOVETYPE_LADDER', ''] }])!)).toEqual([0, 1, 0]);
  });
  it('are climbed by the height alone, never read as bound hands, the item put away', () => {
    expect(climbArms(0)).toEqual([0, 0]);
    for (const s of [0.01, 0.5, 1]) {
      const [act, p] = climbArms(s);
      expect(act).toBe(ACTION.cuffed);
      expect(Math.round(p * 63)).toBeGreaterThan(0);
      expect(Math.round(p * 63)).toBeLessThan(63);
      expect(itemAway(act, Math.round(p * 63))).toBe(true);
    }
    expect(climbPhase(-0.25 * CLIMB_TURN)).toBeCloseTo(0.75, 9);
    expect(climbPhase(3)).toBe(climbPhase(3));
  });
});

describe('planting and defusing', () => {
  /** One player's rows: walking a metre a row until `stop`, then standing; the rows of `events` where they are then. */
  const table = (stop: number, events: readonly (readonly [string, number])[]) => {
    const names = ['position', ...new Set(events.map((e) => e[0]))];
    const rows: [number, number][] = [...Array.from({ length: 121 }, (_, i): [number, number] => [0, i / 4]), ...events.map(([n, t]): [number, number] => [names.indexOf(n), t])].sort((a, b) => a[1] - b[1]);
    return {
      count: rows.length,
      time: Float64Array.from(rows, (r) => r[1]),
      px: Float32Array.from(rows, (r) => 4 * Math.min(0, r[1] - stop)),
      py: new Float32Array(rows.length),
      pz: new Float32Array(rows.length),
      personId: new Uint32Array(rows.length),
      personLabels: ['made up'],
      attrs: [{ name: 'event', kind: 'category', data: Uint32Array.from(rows, (r) => r[0]), categories: names }],
    } as unknown as Dataset;
  };
  const kneels = (d: Dataset, t: number) => actionAt(actionsOf(d), 0, t)[0] === ACTION.use;
  it('ends with the row that says it is done, and began when the player came to stand', () => {
    const d = table(17, [['plant', 20]]);
    expect([16, 17.5, 19.5, 20.5, 23].map((t) => kneels(d, t))).toEqual([false, true, true, false, false]);
    // Waiting long on the spot first is not planting.
    const w = table(5, [['spike_planted', 20]]);
    expect([14, 16.5, 19.5, 20.5].map((t) => kneels(w, t))).toEqual([false, true, true, false]);
    const f = table(5, [['defuse', 20]]);
    expect([9, 10.5, 19.5, 20.5].map((t) => kneels(f, t))).toEqual([false, true, true, false]);
  });
  it('lasts from the row that begins it to the one that ends it or leaves it off', () => {
    const d = table(5, [['plant_start', 10], ['plant', 17], ['defuse_start', 20], ['defuse_interrupted', 21.5]]);
    expect([9, 10.5, 16.5, 17.5, 20.7, 21.6, 23].map((t) => kneels(d, t))).toEqual([false, true, true, false, true, false, false]);
    // Begun, and nothing said of its end: four seconds.
    const b = table(5, [['bomb_beginplant', 10]]);
    expect([10.5, 13.5, 14.5].map((t) => kneels(b, t))).toEqual([true, true, false]);
  });
  it('is nothing where the player did not stand', () => expect(actionsOf(table(30, [['plant', 20]])).any).toBe(false));
});

describe('throws and slashes', () => {
  const rows = [['position', 0], ['shot', 4.8], ['throw', 5], ['grenade_thrown', 5.1], ['slash', 9], ['position', 10]] as const;
  const labels = rows.map((r) => r[0]);
  const table = (names: readonly string[]) =>
    ({
      count: rows.length,
      time: Float64Array.from(rows, (r) => r[1]),
      personId: new Uint32Array(rows.length),
      personLabels: ['made up'],
      attrs: [{ name: 'event', kind: 'category', data: Uint32Array.from(rows, (_, i) => i), categories: names }],
    }) as unknown as Dataset;
  const a = actionsOf(table(labels));
  it('a throw lets go at its row, once where the table has it twice, the events in time order', () => {
    expect(Array.from(a.code)).toEqual([THROWS, ACTION.fire, SLASHES]);
    for (let i = 1; i < a.time.length; i++) expect(a.time[i]).toBeGreaterThanOrEqual(a.time[i - 1]);
    const b = actionsOf(table(labels.map((n) => (n === 'throw' ? 'position' : n))));
    expect(Array.from(b.code)).toEqual([THROWS, ACTION.fire, SLASHES]);
    expect(b.time[0]).toBeCloseTo(5.1 - THROW_S / 2, 6);
    const c = actionsOf(table(labels.map((n) => (n === 'shot' ? 'hurt' : n))));
    expect(actionAt(c, 0, 5 - THROW_S / 2 - 0.01)[0]).toBe(0);
    expect(actionAt(c, 0, 5)[0]).toBe(THROWS);
    expect(actionAt(c, 0, 5)[1]).toBeCloseTo(0.5, 2);
    expect([4.9, 5.05, 5.9, 6.2].map((t) => letGo(c, 0, t))).toEqual([false, true, true, false]);
    expect(letGo(c, 0, 9.1)).toBe(false);
  });
  it('the arm goes over in steps no longer than a frame, from the ready and back to it; a shot never reads as one', () => {
    let most = 0;
    let last = swingTurn(0);
    for (let s = 0; s <= 1; s += 1 / (THROW_S * 60)) {
      const [act, p] = swingArms(THROWS, s);
      expect(act).toBe(ACTION.fire);
      expect(Math.round(p * 63)).toBeGreaterThanOrEqual(SWING);
      expect(Math.round(p * 63)).toBeLessThan(64);
      most = Math.max(most, Math.abs(swingTurn(s) - last));
      last = swingTurn(s);
    }
    expect(most).toBeLessThan(0.5);
    expect(swingTurn(0)).toBe(0);
    expect(swingTurn(1)).toBeCloseTo(0, 9);
    expect(swingTurn(0.4)).toBeGreaterThan(1.2);
    for (let st = 0; st < 16; st++) for (const p of [0, 0.5, 1]) expect(Math.round(shotFrom(st, p) * 63)).toBeLessThan(SWING);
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
