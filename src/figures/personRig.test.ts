import { describe, expect, it } from 'vitest';
import { articulate, expand, meshOf, MESH_STRIDE, NO_PITCH, type FigureBatch } from './instances';
import { CATALOG } from './catalog';
import { ACTION, AIM_STEP, GaitTracker, gaitStride, gaitWord, GAIT_MARK, LIMB, parseRig, PERSON_KIND, poseParts, poseWord, POSE_MARK, SPEED_STEPS, speedQ, syntheticRig, type PersonRig } from './personRig';
import { finish, newKit, type Template } from './kit';
import { block } from './parts';
import { figureGlslVs, figureWgsl } from '../render/figureShaders';
import { VertexBuffer } from '../race/geometry';
import { tintOf } from './tint';

/** A plain standing person 1.8 m tall, legs apart, arms out in a T: the shape of a game model in its bind pose. */
function tposed(): { t: Template; rig: PersonRig } {
  const k = newKit();
  const fr = k.fr;
  const c: [number, number, number] = [0.5, 0.5, 0.5];
  for (const z of [-0.1, 0.1]) {
    block(k.fixed, fr, [0, z, 0.25], 0.12, 0.12, 0.5, c);
    block(k.fixed, fr, [0, z, 0.72], 0.14, 0.14, 0.44, c);
  }
  block(k.fixed, fr, [0, 0, 1.2], 0.25, 0.4, 0.6, c);
  block(k.fixed, fr, [0, 0, 1.65], 0.2, 0.2, 0.25, c);
  for (const z of [-1, 1]) {
    block(k.fixed, fr, [0, z * 0.38, 1.42], 0.1, 0.3, 0.1, c);
    block(k.fixed, fr, [0, z * 0.68, 1.42], 0.09, 0.3, 0.09, c);
  }
  const t = finish(k, 'ground');
  const rig = parseRig({
    format: 1,
    pose: 'tpose',
    armed: false,
    points: {
      pelvis: [0, 0.95, 0],
      spine: [0, 1.15, 0],
      neck: [0, 1.5, 0],
      head: [0, 1.65, 0],
      hip_l: [0, 0.94, -0.1],
      knee_l: [0, 0.5, -0.1],
      ankle_l: [0, 0.08, -0.1],
      hip_r: [0, 0.94, 0.1],
      knee_r: [0, 0.5, 0.1],
      ankle_r: [0, 0.08, 0.1],
      shoulder_l: [0, 1.42, -0.22],
      elbow_l: [0, 1.42, -0.52],
      wrist_l: [0, 1.42, -0.8],
      shoulder_r: [0, 1.42, 0.22],
      elbow_r: [0, 1.42, 0.52],
      wrist_r: [0, 1.42, 0.8],
    },
  })!;
  return { t, rig };
}

function rigged(): { m: Float32Array; count: number; L: number } {
  const { t, rig } = tposed();
  t.rig = rig;
  const mesh = meshOf(t);
  return { m: mesh.data, count: mesh.count, L: Math.floor(-mesh.data[21]) / 1000 };
}

/** The vertex of a limb nearest a point at rest. */
function nearest(m: Float32Array, count: number, limb: number, at: [number, number, number]): number {
  let best = -1;
  let bd = Infinity;
  for (let v = 0; v < count; v++) {
    const p = v * MESH_STRIDE;
    if (Math.floor(m[p + 19] + 0.0005) !== limb) continue;
    const d = Math.hypot(m[p] - at[0], m[p + 1] - at[1], m[p + 2] - at[2]);
    if (d < bd) {
      bd = d;
      best = p;
    }
  }
  return best;
}

const at: number[] = [0, 0, 0];
function posed(m: Float32Array, p: number, A: number, B: number): [number, number, number] {
  articulate(m, p, m[p], m[p + 1], m[p + 2], A, B, true, at, 0);
  return [at[0], at[1], at[2]];
}

describe('people: the words', () => {
  it('carry the gait and the pose and round-trip', () => {
    const A = gaitWord(speedQ(1.4), 0.5, 0.3);
    expect(A).toBeGreaterThanOrEqual(GAIT_MARK);
    expect(A - GAIT_MARK - Math.floor(A - GAIT_MARK)).toBeCloseTo(0.3, 4);
    const B = poseWord(2, -0.4, 0.2, ACTION.reload, 0.6);
    const q = poseParts(B);
    expect(q.team).toBe(2);
    expect(q.lean).toBeCloseTo(-0.4, 1);
    expect(Math.abs(q.aim - 0.2)).toBeLessThanOrEqual(AIM_STEP / 2 + 1e-6);
    expect(q.action).toBe(ACTION.reload);
    expect(q.progress).toBeCloseTo(0.6, 1);
    // Whole numbers below float32's 2^24: exact on the GPU.
    expect(Math.fround(B)).toBe(B);
  });

  it('leave a slot without a word standing still in its own colours', () => {
    for (const B of [NO_PITCH, -0.3, 0.2, 1.4]) expect(poseParts(B)).toEqual({ team: 3, lean: 0, aim: 0, action: 0, progress: 0 });
    expect(POSE_MARK).toBeGreaterThan(Math.PI);
  });
});

describe('people: the rig', () => {
  it('needs legs below the hips and a neck above', () => {
    expect(parseRig({ format: 1, points: { hip_l: [0, 1, 0], hip_r: [0, 1, 0], knee_l: [0, 1.5, 0], knee_r: [0, 0.5, 0], neck: [0, 1.6, 0] } })).toBeNull();
    expect(parseRig({ format: 2, points: {} })).toBeNull();
  });

  it('puts every vertex of a person on a limb, legs at the sides', () => {
    const { m, count } = rigged();
    const limbs = new Set<number>();
    for (let v = 0; v < count; v++) {
      const p = v * MESH_STRIDE;
      expect(m[p + 12]).toBe(PERSON_KIND);
      const limb = Math.floor(m[p + 19] + 0.0005);
      limbs.add(limb);
      if (m[p + 1] < 0.4) expect(limb).toBe(m[p + 2] < 0 ? LIMB.legL : LIMB.legR);
    }
    expect([...limbs].sort()).toEqual([LIMB.legL, LIMB.legR, LIMB.armL, LIMB.armR, LIMB.upperFree].sort());
  });

  it('lowers the arms of a T pose to the sides', () => {
    const { m, count } = rigged();
    let lowest = Infinity;
    let widest = 0;
    for (let v = 0; v < count; v++) {
      const p = v * MESH_STRIDE;
      const limb = Math.floor(m[p + 19] + 0.0005);
      if (limb !== LIMB.armL && limb !== LIMB.armR) continue;
      lowest = Math.min(lowest, m[p + 1]);
      widest = Math.max(widest, Math.abs(m[p + 2]));
    }
    // Built out to 0.83 m at shoulder height; hanging, the hands come down by the hips.
    expect(widest).toBeLessThan(0.5);
    expect(lowest).toBeLessThan(0.95);
  });

  it('is made for a built standing soldier, not for one lying down', () => {
    const t = CATALOG.soldier.build();
    expect(t.rig).toBeTruthy();
    expect(meshOf(t).person).toBe(true);
    expect(syntheticRig(CATALOG['soldier-prone'].build())).toBeNull();
    expect(CATALOG['soldier-prone'].build().rig).toBeUndefined();
  });
});

describe('people: the pose', () => {
  it('stands still with no gait word and strides further the faster they go', () => {
    const { m, count, L } = rigged();
    const foot = nearest(m, count, LIMB.legL, [0, 0, -0.1]);
    const reach = (v: number) => {
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = 0; i < 64; i++) {
        const x = posed(m, foot, gaitWord(speedQ(v), 0, i / 64), poseWord(1, 0, 0, 0, 0))[0];
        lo = Math.min(lo, x);
        hi = Math.max(hi, x);
      }
      return hi - lo;
    };
    expect(reach(0)).toBeLessThan(1e-3);
    const walk = reach(1.4);
    const run = reach(4);
    expect(walk).toBeGreaterThan(0.3 * L);
    expect(run).toBeGreaterThan(walk);
    // Running lifts the feet higher.
    const lift = (v: number) => Math.max(...Array.from({ length: 64 }, (_, i) => posed(m, foot, gaitWord(speedQ(v), 0, i / 64), POSE_MARK)[1]));
    expect(lift(4)).toBeGreaterThan(lift(1.4));
  });

  it('keeps the standing foot still on the ground (no foot sliding)', () => {
    const { m, count, L } = rigged();
    const foot = nearest(m, count, LIMB.legL, [0, 0, -0.1]);
    for (const v of [1.2, 1.4, 3, 4.5]) {
      const g = new GaitTracker();
      const dt = 1 / 60;
      let prev: [number, number] | null = null;
      let planted = 0;
      let worst = 0;
      for (let i = 0; i < 600; i++) {
        const t = i * dt;
        const x = v * t;
        const { word } = g.step(1, x, 0, 0, 1, 0, t, 1, L, 0);
        // The sole under the ankle (the foot's own corners roll over it as the shin tilts).
        articulate(m, foot, 0, 0, -0.1, word, POSE_MARK, true, at, 0);
        const f = [at[0], at[1], at[2]];
        const wx = x + f[0];
        if (i > 60 && f[1] < 0.002 && prev && prev[1] < 0.002) {
          worst = Math.max(worst, Math.abs(wx - prev[0]) / dt);
          planted++;
        }
        prev = [wx, f[1]];
      }
      // A good part of the time on the ground, and there it moves at under 5 % of the body's speed.
      expect(planted).toBeGreaterThan(100);
      expect(worst).toBeLessThan(0.05 * v);
    }
  });

  it('moves the stride phase with the distance, at the stride the shader sweeps by', () => {
    const g = new GaitTracker();
    const L = 0.94;
    let last = g.step(7, 0, 0, 0, 1, 0, 0, 1, L, 0).word;
    let cycles = 0;
    for (let i = 1; i <= 600; i++) {
      const w = g.step(7, 1.4 * (i / 60), 0, 0, 1, 0, i / 60, 1, L, 0).word;
      const d = (w % 1) - (last % 1);
      cycles += d < -0.5 ? d + 1 : d;
      last = w;
    }
    const S = gaitStride(speedQ(1.4) / SPEED_STEPS, L);
    // Ten seconds at 1.4 m/s, minus the speed's easing at the start.
    expect(cycles).toBeGreaterThan((13.4 / S) * 0.97);
    expect(cycles).toBeLessThan((14 / S) * 1.04);
  });

  it('crouches, kneels to plant, falls when killed and lies down', () => {
    const { m, count } = rigged();
    const head = nearest(m, count, LIMB.upperFree, [0, 1.7, 0]);
    const h = (A: number, B: number) => posed(m, head, A, B)[1];
    const stand = h(gaitWord(0, 0, 0), poseWord(1, 0, 0, 0, 0));
    expect(h(gaitWord(0, 1, 0), poseWord(1, 0, 0, 0, 0))).toBeLessThan(stand - 0.25);
    expect(h(gaitWord(0, 0, 0), poseWord(1, 0, 0, ACTION.use, 1))).toBeLessThan(stand - 0.25);
    expect(h(gaitWord(0, 0, 0), poseWord(1, 0, 0, ACTION.dead, 1))).toBeLessThan(0.6);
    expect(h(gaitWord(0, 0, 0), poseWord(1, 0, 0, ACTION.prone, 1))).toBeLessThan(0.6);
    // Halfway through the fall it is on its way down, backwards.
    const mid = posed(m, head, gaitWord(0, 0, 0), poseWord(1, 0, 0, ACTION.dead, 0.5));
    expect(mid[1]).toBeLessThan(stand);
    expect(mid[0]).toBeLessThan(0);
  });

  it('turns the head to the aim', () => {
    const { m, count } = rigged();
    const nose = nearest(m, count, LIMB.upperFree, [0.1, 1.65, 0]);
    const up = posed(m, nose, gaitWord(0, 0, 0), poseWord(1, 0, 0.5, 0, 0));
    const down = posed(m, nose, gaitWord(0, 0, 0), poseWord(1, 0, -0.5, 0, 0));
    expect(up[1]).toBeGreaterThan(down[1]);
  });
});

describe('people: team colour', () => {
  it('washes a model person with the team by the setting, keeps a built uniform', () => {
    const { m } = rigged();
    const batch = (team: 0 | 1 | 2): number[] => {
      const d = new Float32Array(16);
      d.set([0, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, gaitWord(0, 0, 0), 0, 0, 1, poseWord(team, 0, 0, 0, 0)]);
      const out = new VertexBuffer();
      const b: FigureBatch = { mesh: { id: -1, data: m.slice(0, 3 * MESH_STRIDE), count: 3 }, data: d, count: 1 };
      expand(b, out);
      return [out.data[3], out.data[4], out.data[5]];
    };
    const off = batch(0);
    const strong = batch(2);
    // Blue team: strong takes the grey a good way to blue.
    expect(strong[2] - strong[0]).toBeGreaterThan(off[2] - off[0] + 0.1);
    expect(tintOf(2.55).amount).toBeCloseTo(0.55, 5);
    expect(tintOf(2).amount).toBeCloseTo(0.35, 5);
  });
});

describe('people: the shaders', () => {
  it('pose people in both renderers', () => {
    for (const s of [figureGlslVs(), figureGlslVs(true), figureWgsl(), figureWgsl(true, true)]) {
      expect(s).toContain('personPose(');
      expect(s).toContain('personTint(');
    }
  });
});
