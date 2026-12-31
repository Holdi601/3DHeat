import { describe, expect, it } from 'vitest';
import { oneHanded } from './heldItems';
import { MESH_STRIDE } from './instances';
import { ACTION, climbArms, gaitWord, LIMB, personArticulate, poseWord, REACH_STEP, reachOf, reachBits, readyGrip, SWING, stanceParts, stanceWord, WEAPON, type PersonRig } from './personRig';

/** The joints of a person 1.8 m tall as game models have them, the arms hanging. */
const points = {
  pelvis: [0, 0.97, 0], spine: [0, 1.1, 0], neck: [-0.03, 1.54, 0], head: [0, 1.65, 0],
  hip_l: [0, 0.94, -0.1], knee_l: [0, 0.5, -0.1], ankle_l: [0, 0.08, -0.1],
  hip_r: [0, 0.94, 0.1], knee_r: [0, 0.5, 0.1], ankle_r: [0, 0.08, 0.1],
  shoulder_l: [-0.04, 1.46, -0.19], elbow_l: [-0.01, 1.19, -0.23], wrist_l: [0.06, 0.95, -0.25],
  shoulder_r: [-0.04, 1.46, 0.19], elbow_r: [-0.01, 1.19, 0.23], wrist_r: [0.06, 0.95, 0.25],
};
const rig = { pose: 'stand', armed: false, points } as unknown as PersonRig;
const grip = readyGrip(rig, 0)!;
/** A leg of 0.94 m, and the palm 1.3 forearms under the elbow, straight down as a lowered arm has it (half leg lengths). */
const below = 1.3 * Math.hypot(0.07, 0.24, 0.02);
const legs = -(940 + below / 1.88);
const row = (p: number[], q: number[], limb: number) => {
  const m = new Float32Array(MESH_STRIDE);
  m.set([...p, ...q, limb + 0.99, 1, legs], 13);
  return m;
};
const arm = row(points.shoulder_l, points.elbow_l, LIMB.armL);
const item = row(points.spine, [-0.04, 1.46, 0], LIMB.item);
/** Between the palm of the left hand and the place `ahead` of the grip, metres. */
function apart(state: number, reach: number, ahead: number, aim = 0, level = 0): number {
  const [a, b] = [[0, 0, 0], [0, 0, 0]];
  const [A, B, C] = [gaitWord(0, 0), poseWord(1, 0, aim, ACTION.weapon, state / 63), stanceWord(level, false, 0, 0, reach)];
  const l = Math.hypot(0.25, 1, 0.04) / below;
  personArticulate(arm, 0, -0.01 + 0.25 / l, 1.19 - 1 / l, -0.23 - 0.04 / l, A, B, C, true, 0, a);
  personArticulate(item, 0, grip[0] + ahead, grip[1], grip[2], A, B, C, true, 0, b);
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

describe('an item held in one hand', () => {
  const armR = row(points.shoulder_r, points.elbow_r, LIMB.armR);
  const hand = (m: Float32Array, side: number, act: number, code: number, reach = 0, speed = 0) => {
    const o = [0, 0, 0];
    personArticulate(m, 0, 0.09, 0.84, 0.25 * side, gaitWord(speed, 0.3), poseWord(1, 0, 0, act, code / 63), stanceWord(0, false, 0, 0, reach), true, 0, o);
    return o;
  };
  it('leaves the left arm as an empty one, standing and running, and the right hand where the item is', () => {
    for (const speed of [0, 60])
      for (const reach of [0, 2]) {
        const free = hand(arm, -1, 0, 0, 0, speed);
        const single = hand(arm, -1, ACTION.weapon, WEAPON.single, reach, speed);
        for (let i = 0; i < 3; i++) expect(single[i]).toBeCloseTo(free[i], 5);
        const ready = hand(armR, 1, ACTION.weapon, WEAPON.ready, 0, speed);
        const held = hand(armR, 1, ACTION.weapon, WEAPON.single, reach, speed);
        for (let i = 0; i < 3; i++) expect(held[i]).toBeCloseTo(ready[i], 5);
      }
    expect(Math.hypot(...hand(arm, -1, ACTION.weapon, WEAPON.ready).map((v, i) => v - hand(arm, -1, 0, 0)[i]))).toBeGreaterThan(0.2);
  });
  it('goes with the hand through a throw', () => {
    const at = (code: number) => {
      const o = [0, 0, 0];
      personArticulate(item, 0, grip[0], grip[1], grip[2], gaitWord(0, 0), poseWord(1, 0, 0, ACTION.fire, code / 63), stanceWord(0, false, 0, 0), true, 0, o);
      return o;
    };
    const palm = (code: number) => {
      const o = [0, 0, 0];
      personArticulate(armR, 0, 0.0825, 0.89, 0.255, gaitWord(0, 0), poseWord(1, 0, 0, ACTION.fire, code / 63), stanceWord(0, false, 0, 0), true, 0, o);
      return o;
    };
    let high = 0;
    for (let c = SWING; c < 64; c++) {
      const [h, i] = [palm(c), at(c)];
      expect(Math.hypot(h[0] - i[0], h[1] - i[1], h[2] - i[2]), `step ${c}`).toBeLessThan(0.05);
      high = Math.max(high, h[1]);
    }
    // Over the shoulder.
    expect(high).toBeGreaterThan(1.6);
  });
  it('is a knife or a grenade by its name, no gun, no launcher', () => {
    for (const n of ['Knife', 'weapon_knife_karambit', 'weapon_bayonet', 'High Explosive Grenade', 'Molotov', 'Flashbang', 'Grenade_CSGas_V2', 'Melee_Knife']) expect(oneHanded(n), n).toBe(true);
    for (const n of ['AK-47', 'Glock-18', 'C4 Explosive', 'Launcher_M320_Bang', 'M32A1_Gas', 'Grenade launcher', 'BallisticShield', '']) expect(oneHanded(n), n).toBe(false);
  });
});

describe('on a ladder', () => {
  const leg = (side: number) => row([0, 0.94, 0.1 * side], [0, 0.5, 0.1 * side], side < 0 ? LIMB.legL : LIMB.legR);
  const armOf = { [-1]: arm, 1: row(points.shoulder_r, points.elbow_r, LIMB.armR) } as Record<number, Float32Array>;
  const [act, p] = climbArms(1);
  const at = (m: Float32Array, q: number[], phase: number) => {
    const o = [0, 0, 0];
    personArticulate(m, 0, q[0], q[1], q[2], gaitWord(0, phase), poseWord(1, 0, 0, act, p), stanceWord(0, false, 0, 0), true, 0, o);
    return o;
  };
  it('a hand is up before the head with the other foot, in turn, the hands before the body', () => {
    for (const side of [-1, 1]) {
      const up = side < 0 ? 0.75 : 0.25;
      const down = 1 - up;
      const hand = (ph: number) => at(armOf[side], [0.09, 0.84, 0.25 * side], ph);
      expect(hand(up)[1]).toBeGreaterThan(1.75);
      expect(hand(down)[1]).toBeLessThan(hand(up)[1] - 0.3);
      expect(hand(up)[0]).toBeGreaterThan(0.05);
      const foot = (ph: number) => at(leg(-side), [0, 0.08, -0.1 * side], ph);
      expect(foot(up)[1]).toBeGreaterThan(foot(down)[1] + 0.25);
      expect(foot(up)[0]).toBeGreaterThan(0.05);
    }
  });
});

describe('the left hand on a long gun', () => {
  it('is at the handguard within four centimetres where the arm gets there with its elbow bent, at any aim, standing and crouched', () => {
    for (const reach of [0, 4, 6])
      for (const state of [WEAPON.ready, WEAPON.low, WEAPON.high, WEAPON.ads])
        for (const aim of [-0.9, 0, 0.9])
          for (const level of [0, 1])
            expect(apart(state, reach, reach * REACH_STEP, aim, level), `state ${state}, reach ${reach}, aim ${aim}, level ${level}`).toBeLessThan(0.04);
  });
  it('stays on the way between two holds and through a shot', () => {
    for (const code of [18, 25, 34, 41, 50, 60]) expect(apart(code, 6, 6 * REACH_STEP)).toBeLessThan(0.04);
  });
  it('further ahead it stays on the gun with the elbow bent, not on a stiff arm', () => {
    const sh = [-0.04, 1.46, -0.19];
    for (const reach of [10, 15]) {
      let best = Infinity;
      let where = 0;
      for (let a = 0.1; a < 0.4; a += 0.01) {
        const off = apart(WEAPON.ready, reach, a);
        if (off < best) [best, where] = [off, a];
      }
      expect(best, `reach ${reach}`).toBeLessThan(0.04);
      const far = Math.hypot(grip[0] + where - sh[0], grip[1] - sh[1], sh[2]);
      const whole = Math.hypot(0.03, 0.27, 0.04) + below;
      expect(far / whole, `reach ${reach}`).toBeLessThan(0.95);
      expect(where, `reach ${reach}`).toBeGreaterThan(0.15);
    }
  });
  it('the reach nearest to where the item is taken; the stance word keeps it beside all else', () => {
    expect([0, 0.01, 0.14, 0.25, 0.8].map(reachOf)).toEqual([0, 0, 5, 10, 15]);
    for (let reach = 0; reach < 16; reach++) {
      expect(stanceWord(1.5, true, -0.7, 1, reach)).toBe(stanceWord(1.5, true, -0.7, 1) + reachBits(reach));
      const s = stanceParts(stanceWord(1.5, true, -0.7, 1, reach));
      expect(s.reach).toBe(reach);
      expect(s.supine).toBe(true);
      expect(s.air).toBe(1);
      expect(s.level).toBeCloseTo(1.5, 2);
      expect(s.legs).toBeCloseTo(-0.7, 1);
      expect(Math.fround(stanceWord(2, true, 2, 1, reach))).toBe(stanceWord(2, true, 2, 1, reach));
    }
  });
});
