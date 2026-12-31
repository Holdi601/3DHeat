import { describe, expect, it } from 'vitest';
import { articulate, expand, meshOf, MESH_STRIDE, NO_PITCH, type FigureBatch } from './instances';
import { CATALOG } from './catalog';
import { ACTION, AIM_STEP, attachRig, commonRig, standUp, gaitWord, GAIT_MARK, KIND_AT, LIMB, parseRig, PERSON_KIND, poseParts, poseWord, POSE_MARK, rigMesh, shapeRig, speedQ, stanceParts, stanceWord, syntheticRig, WEAPON, type PersonRig } from './personRig';
import { finish, newKit, type Template } from './kit';
import { block } from './parts';
import { figureGlslVs, figureWgsl } from '../render/figureShaders';
import { VertexBuffer } from '../race/geometry';
import { tintOf } from './tint';
import { receivedMesh, sentMesh } from './modelMesh';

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
function posed(m: Float32Array, p: number, A: number, B: number, C = 0): [number, number, number] {
  articulate(m, p, m[p], m[p + 1], m[p + 2], A, B, true, at, 0, C);
  return [at[0], at[1], at[2]];
}

describe('people: the words', () => {
  it('carry the gait, the pose and the stance and round-trip', () => {
    const A = gaitWord(speedQ(1.4), 0.3);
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
    const C = stanceWord(1.5, true, -0.7, 0.5);
    expect(Math.fround(C)).toBe(C);
    const g = stanceParts(C);
    expect(g.level).toBeCloseTo(1.5, 2);
    expect(g.supine).toBe(true);
    expect(g.legs).toBeCloseTo(-0.7, 1);
    expect(g.air).toBeCloseTo(4 / 7, 6);
    expect(stanceParts(stanceWord(2, false, Math.PI / 2, 1))).toEqual({ level: 2, supine: false, legs: Math.PI / 2, air: 1, reach: 0, sit: -1 });
    // An up axis is no stance.
    expect(stanceParts(1).level).toBe(0);
  });

  it('leave a slot without a word standing still in its own colours', () => {
    for (const B of [NO_PITCH, -0.3, 0.2, 1.4]) expect(poseParts(B)).toEqual({ team: 3, lean: 0, aim: 0, action: 0, progress: 0 });
    expect(POSE_MARK).toBeGreaterThan(Math.PI);
  });
});

describe('people: the rig', () => {
  // A game model's far build is drawn up to 100 px long: without a rig it stood through the bed of the pickup it sat on.
  it('every build of a person has the rig, so one far off sits and crouches as one near', () => {
    const t = tposed().t;
    const coarse = tposed().t;
    const far = tposed().t;
    for (const x of [t, coarse, far]) delete x.rig;
    t.coarse = () => coarse;
    t.far = () => far;
    attachRig('soldier', t);
    expect(t.rig).toBeTruthy();
    for (const b of [t.coarse!(), t.far!()]) {
      expect(b.rig).toBe(t.rig);
      expect(meshOf(b).person).toBe(true);
    }
  });

  it('needs legs below the hips and a neck above', () => {
    expect(parseRig({ format: 1, points: { hip_l: [0, 1, 0], hip_r: [0, 1, 0], knee_l: [0, 1.5, 0], knee_r: [0, 0.5, 0], neck: [0, 1.6, 0] } })).toBeNull();
    expect(parseRig({ format: 2, points: {} })).toBeNull();
    // Feet above the hips: no person.
    expect(parseRig({ format: 1, points: { hip_l: [0, 1, 0], hip_r: [0, 1, 0], knee_l: [0, 0.5, 0], knee_r: [0, 0.5, 0], ankle_l: [0, 1.2, 0], ankle_r: [0, 0.1, 0], neck: [0, 1.6, 0] } })).toBeNull();
  });

  it('keeps the joints of a unit whose rest pose is a deep squat (knees above the hips)', () => {
    const z = (y: number, s: number): [number, number, number] => [0, y, s];
    const squat = {
      format: 1,
      points: {
        pelvis: [0, 0.65, 0], hip_l: [0, 0.5, -0.1], knee_l: [0.2, 0.55, -0.45], ankle_l: [-0.15, 0.25, -0.3],
        hip_r: [0, 0.5, 0.1], knee_r: [0.2, 0.6, 0.45], ankle_r: [-0.15, 0.25, 0.3], neck: [0.5, 1.4, 0], head: [0.6, 1.6, 0],
        shoulder_l: [0.45, 1.3, -0.25], shoulder_r: [0.45, 1.3, 0.25], elbow_l: [0.6, 1.0, -0.35], elbow_r: [0.6, 1.0, 0.35], wrist_l: [0.7, 0.8, -0.3], wrist_r: [0.7, 0.8, 0.3],
      },
    };
    const rig = parseRig(squat);
    expect(rig).not.toBeNull();
    expect(rig!.points.knee_r).toEqual([0.2, 0.6, 0.45]);
    expect(Object.keys(rig!.points)).toHaveLength(15);
    // Its mesh takes the rig: every vertex a person's.
    const pts = [z(0, -0.3), z(0.5, -0.1), z(1.4, 0), z(0, 0.3), z(0.5, 0.1), z(1.6, 0)];
    const m = new Float32Array(pts.length * MESH_STRIDE);
    pts.forEach((p, i) => m.set(p, i * MESH_STRIDE));
    expect(rigMesh(m, pts.length, rig!)).toBe(true);
    for (let v = 0; v < pts.length; v++) expect(m[v * MESH_STRIDE + KIND_AT]).toBe(PERSON_KIND);
  });

  /** A person made in a firing stance: the left knee before the hip, the right foot behind it. */
  const stance = (dy = 0): PersonRig =>
    parseRig({
      format: 1,
      pose: 'stance',
      armed: true,
      points: { pelvis: [0, 0.8 + dy, 0], neck: [0.2, 1.4 + dy, 0], hip_l: [0, 0.8 + dy, -0.1], knee_l: [0.26, 0.55, -0.1], ankle_l: [0.26, 0.12, -0.1], hip_r: [0, 0.8 + dy, 0.1], knee_r: [0.05, 0.46, 0.1], ankle_r: [-0.18, 0.1, 0.1] },
    })!;

  it('stands a figure up that was made with bent legs', () => {
    const rig = stance();
    const p = rig.points;
    const at = [p.hip_l!, p.knee_l!, p.ankle_l!, p.knee_r!, p.ankle_r!, [0.26, 0, -0.1], [-0.18, 0, 0.1], [0.36, 0.02, -0.1], [0.2, 1.4, 0]] as [number, number, number][];
    const m = new Float32Array(at.length * MESH_STRIDE);
    at.forEach((q, i) => m.set(q, i * MESH_STRIDE));
    const up = standUp(m, at.length, rig);
    const now = (i: number) => [m[i * MESH_STRIDE], m[i * MESH_STRIDE + 1], m[i * MESH_STRIDE + 2]];
    for (const s of ['l', 'r'] as const) {
      const [hip, knee, ankle] = [up.points[`hip_${s}`]!, up.points[`knee_${s}`]!, up.points[`ankle_${s}`]!];
      expect(knee[0]).toBeCloseTo(hip[0], 6);
      expect(ankle[0]).toBeCloseTo(hip[0], 6);
      // The bones keep their lengths but for what sets both feet on one ground.
      const len = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      expect(Math.abs(len(hip, ankle) - len(p[`hip_${s}`]!, p[`knee_${s}`]!) - len(p[`knee_${s}`]!, p[`ankle_${s}`]!))).toBeLessThan(0.04);
    }
    // The soles are on the ground they were on, right under the ankles, the toe still before the heel; the head came up.
    expect(now(5)[0]).toBeCloseTo(0, 5);
    for (const i of [5, 6]) expect(Math.abs(now(i)[1])).toBeLessThan(1e-5);
    expect(now(7)[0]).toBeCloseTo(0.1, 5);
    expect(now(8)[1]).toBeGreaterThan(1.45);
    // One with straight legs stays as it is.
    const t = tposed();
    const mesh = new Float32Array(MESH_STRIDE);
    expect(standUp(mesh, 1, t.rig)).toBe(t.rig);
  });

  it('lends the joints a pack\'s people share to one that came without', () => {
    const all = Array.from({ length: 11 }, (_, i) => stance((i - 5) / 100));
    expect(commonRig(all)!.points.hip_l![1]).toBeCloseTo(0.8, 6);
    // Too few, or people who stand each their own way: none.
    expect(commonRig(all.slice(0, 5))).toBeNull();
    expect(commonRig(all.map((r, i) => ({ ...r, pose: `p${i % 3}` })))).toBeNull();
  });

  it('comes from the model worker still a person (the people placed on the graphics card walk and crouch)', () => {
    const { t, rig } = tposed();
    t.rig = rig;
    const m = meshOf(t);
    expect(m.person).toBe(true);
    const { id, ...sent } = receivedMesh(sentMesh(m), 7);
    const { id: _own, ...built } = m;
    expect(id).toBe(7);
    expect(sent).toEqual(built);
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

describe('people: a rig from the shape', () => {
  it('finds the joints of a figure in a T pose with no skeleton', () => {
    const { t, rig } = tposed();
    const got = shapeRig(t)!;
    expect(got).toBeTruthy();
    expect(got.armed).toBe(false);
    for (const [name, far] of [['hip_l', 0.12], ['knee_r', 0.12], ['ankle_l', 0.08], ['shoulder_r', 0.12], ['elbow_l', 0.12], ['wrist_r', 0.15], ['neck', 0.12]] as const) {
      const a = got.points[name]!;
      const b = rig.points[name]!;
      expect(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), name).toBeLessThan(far);
    }
  });

  it('is made for a built operator on the ring of their side, the ring staying on the ground', () => {
    const t = CATALOG['op-ash-rifle-attack'].build();
    expect(t.rig).toBeTruthy();
    const mesh = meshOf(t);
    const m = mesh.data;
    let ring = 0;
    for (let v = 0; v < mesh.count; v++) {
      const p = v * MESH_STRIDE;
      if (Math.floor(m[p + 19] + 0.0005) !== LIMB.base) continue;
      ring++;
      expect(m[p + 1]).toBeLessThan(0.05);
      expect(posed(m, p, gaitWord(40, 0.3), POSE_MARK, stanceWord(2, false, 0, 0))).toEqual([m[p], m[p + 1], m[p + 2]]);
    }
    expect(ring).toBeGreaterThan(100);
  });

  it('is none for a figure that holds its arms in, or stands on no two legs', () => {
    expect(shapeRig(CATALOG.soldier.build())).toBeNull();
    const k = newKit();
    block(k.fixed, k.fr, [0, 0, 0.6], 0.5, 0.5, 1.2, [0.5, 0.5, 0.5]);
    block(k.fixed, k.fr, [0, 0, 1.45], 0.2, 1.7, 0.1, [0.5, 0.5, 0.5]);
    block(k.fixed, k.fr, [0, 0, 1.7], 0.2, 0.2, 0.2, [0.5, 0.5, 0.5]);
    expect(shapeRig(finish(k, 'ground'))).toBeNull();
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
        const x = posed(m, foot, gaitWord(speedQ(v), i / 64), poseWord(1, 0, 0, 0, 0))[0];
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
    const lift = (v: number) => Math.max(...Array.from({ length: 64 }, (_, i) => posed(m, foot, gaitWord(speedQ(v), i / 64), POSE_MARK)[1]));
    expect(lift(4)).toBeGreaterThan(lift(1.4));
  });

  it('crouches, kneels to plant, falls when killed and lies down', () => {
    const { m, count } = rigged();
    const head = nearest(m, count, LIMB.upperFree, [0, 1.7, 0]);
    const h = (A: number, B: number) => posed(m, head, A, B)[1];
    const stand = h(gaitWord(0, 0), poseWord(1, 0, 0, 0, 0));
    expect(posed(m, head, gaitWord(0, 0), POSE_MARK, stanceWord(1, false, 0, 0))[1]).toBeLessThan(stand - 0.25);
    expect(h(gaitWord(0, 0), poseWord(1, 0, 0, ACTION.use, 1))).toBeLessThan(stand - 0.25);
    expect(h(gaitWord(0, 0), poseWord(1, 0, 0, ACTION.dead, 1))).toBeLessThan(0.6);
    const prone = posed(m, head, gaitWord(0, 0), POSE_MARK, stanceWord(2, false, 0, 0));
    expect(prone[1]).toBeLessThan(0.6);
    // On the belly the head is ahead, on the back behind.
    expect(prone[0]).toBeGreaterThan(0.3);
    expect(posed(m, head, gaitWord(0, 0), POSE_MARK, stanceWord(2, true, 0, 0))[0]).toBeLessThan(-0.3);
    // Halfway through the fall it is on its way down, backwards.
    const mid = posed(m, head, gaitWord(0, 0), poseWord(1, 0, 0, ACTION.dead, 0.5));
    expect(mid[1]).toBeLessThan(stand);
    expect(mid[0]).toBeLessThan(0);
  });

  it('raises the hands to give up, standing or kneeling, and binds them behind the back, kneeling or lying', () => {
    const { m, count } = rigged();
    const head = nearest(m, count, LIMB.upperFree, [0, 1.7, 0]);
    for (const [limb, z] of [[LIMB.armL, -0.8], [LIMB.armR, 0.8]] as const) {
      // The hand: the arm's lowest point once its T pose is lowered (`rigMesh`).
      const wrist = nearest(m, count, limb, [0, 0.6, z * 0.3]);
      const out = Math.sign(z);
      for (const level of [0, 1]) {
        const C = stanceWord(level, false, 0, 0);
        const top = posed(m, head, gaitWord(0, 0), poseWord(1, 0, 0, ACTION.surrender, 1), C);
        const up = posed(m, wrist, gaitWord(0, 0), poseWord(1, 0, 0, ACTION.surrender, 1), C);
        // Above the head, out to its own side.
        expect(up[1]).toBeGreaterThan(top[1]);
        expect(up[2] * out).toBeGreaterThan(0.22);
        const bound = posed(m, wrist, gaitWord(0, 0), poseWord(1, 0, 0, ACTION.cuffed, 1), C);
        // Behind the back, in towards the other hand, below the shoulders.
        expect(bound[0]).toBeLessThan(-0.05);
        expect(bound[2] * out).toBeLessThan(0.22);
        expect(bound[1]).toBeLessThan(top[1] - 0.4);
        // Half way: between hanging and raised, no jump.
        const half = posed(m, wrist, gaitWord(0, 0), poseWord(1, 0, 0, ACTION.surrender, 0.5), C);
        const hang = posed(m, wrist, gaitWord(0, 0), poseWord(1, 0, 0, 0, 0), C);
        expect(half[1]).toBeGreaterThan(hang[1]);
        expect(half[1]).toBeLessThan(up[1]);
      }
      // Lying cuffed: the hands stay on the back, low.
      expect(posed(m, wrist, gaitWord(0, 0), poseWord(1, 0, 0, ACTION.cuffed, 1), stanceWord(2, false, 0, 0))[1]).toBeLessThan(0.6);
    }
  });

  it('cowers: down in a crouch whatever the stance says, the hands over the head', () => {
    const { m, count } = rigged();
    const head = nearest(m, count, LIMB.upperFree, [0, 1.7, 0]);
    const cower = poseWord(1, 0, 0, ACTION.weapon, WEAPON.cower / 63);
    const stand = posed(m, head, gaitWord(0, 0), poseWord(1, 0, 0, 0, 0))[1];
    const low = posed(m, head, gaitWord(0, 0), cower, stanceWord(0, false, 0, 0));
    expect(low[1]).toBeLessThan(stand - 0.25);
    for (const [limb, z] of [[LIMB.armL, -0.8], [LIMB.armR, 0.8]] as const) {
      const wrist = nearest(m, count, limb, [0, 0.6, z * 0.3]);
      const hand = posed(m, wrist, gaitWord(0, 0), cower, stanceWord(0, false, 0, 0));
      const hang = posed(m, wrist, gaitWord(0, 0), POSE_MARK, stanceWord(1, false, 0, 0));
      // Up by the head, not hanging by the knees like a plain crouch.
      expect(hand[1]).toBeGreaterThan(low[1] - 0.3);
      expect(hand[1]).toBeGreaterThan(hang[1] + 0.3);
      // At the head, not stretched out behind it or to the side.
      expect(Math.hypot(hand[0] - low[0], hand[2] - low[2])).toBeLessThan(0.36);
    }
  });

  it('holds the weapon at the hip, pointed down, pointed up, at the eye, or not at all (holstered)', () => {
    const { m, count } = rigged();
    const head = nearest(m, count, LIMB.upperFree, [0, 1.7, 0]);
    const top = posed(m, head, gaitWord(0, 0), poseWord(1, 0, 0, 0, 0))[1];
    const hand = (limb: number, code: number, aim = 0) => {
      const wrist = nearest(m, count, limb, [0, 0.6, (limb === LIMB.armL ? -0.8 : 0.8) * 0.3]);
      return posed(m, wrist, gaitWord(0, 0), code ? poseWord(1, 0, aim, ACTION.weapon, code / 63) : poseWord(1, 0, aim, 0, 0));
    };
    for (const limb of [LIMB.armL, LIMB.armR]) {
      const out = limb === LIMB.armL ? -1 : 1;
      const hang = hand(limb, 0);
      const ready = hand(limb, WEAPON.ready);
      const low = hand(limb, WEAPON.low);
      const high = hand(limb, WEAPON.high);
      const ads = hand(limb, WEAPON.ads);
      // Held before the chest: the hands forward and in together, higher than hanging.
      for (const h of [ready, low, high, ads]) {
        expect(h[0]).toBeGreaterThan(hang[0] + 0.07);
        expect(h[2] * out).toBeLessThan(hang[2] * out);
        expect(h[1]).toBeGreaterThan(hang[1]);
      }
      // Pointed down below the hip carry, pointed up above it, at the eye near the head.
      expect(low[1]).toBeLessThan(ready[1]);
      expect(high[1]).toBeGreaterThan(ready[1] + 0.1);
      expect(ads[1]).toBeGreaterThan(ready[1]);
      expect(ads[1]).toBeGreaterThan(top - 0.45);
      // At the eye the arms follow the aim.
      expect(hand(limb, WEAPON.ads, 0.5)[1]).toBeGreaterThan(ads[1]);
      // Holstered: as hanging.
      const away = hand(limb, WEAPON.holstered);
      expect(Math.hypot(away[0] - hang[0], away[1] - hang[1], away[2] - hang[2])).toBeLessThan(1e-6);
    }
    // Lying, the weapon state changes nothing.
    const C = stanceWord(2, false, 0, 0);
    const wrist = nearest(m, count, LIMB.armR, [0, 0.6, 0.24]);
    const lying = posed(m, wrist, gaitWord(0, 0), poseWord(1, 0, 0, 0, 0), C);
    const lyingReady = posed(m, wrist, gaitWord(0, 0), poseWord(1, 0, 0, ACTION.weapon, WEAPON.ready / 63), C);
    expect(Math.hypot(lying[0] - lyingReady[0], lying[1] - lyingReady[1], lying[2] - lyingReady[2])).toBeLessThan(1e-6);
  });

  it('goes from one stance to the next without a jump, no part through the ground', () => {
    const { m, count } = rigged();
    for (const supine of [false, true]) {
      let before: number[] | null = null;
      // The worst over every step, checked once: an expect per corner and step was 700,000 of them, past the
      // time limit in a full run on a busy machine.
      let jump = 0;
      let lowest = Infinity;
      for (let q = 0; q <= 200; q++) {
        const now: number[] = [];
        for (let v = 0; v < count; v += 7) now.push(...posed(m, v * MESH_STRIDE, gaitWord(0, 0.2), POSE_MARK, stanceWord(q / 100, supine, 0, 0)));
        for (let k = 0; k < now.length; k++) {
          if (before) jump = Math.max(jump, Math.abs(now[k] - before[k]));
          if (k % 3 === 1) lowest = Math.min(lowest, now[k]);
        }
        before = now;
      }
      expect(jump).toBeLessThan(0.06);
      expect(lowest).toBeGreaterThan(-0.13);
      // Lying, all of it is low.
      expect(Math.max(...before!.filter((_, k) => k % 3 === 1))).toBeLessThan(0.65);
    }
  });

  it('keeps a held weapon on the aim standing, crouched and lying', () => {
    const t = CATALOG.soldier.build();
    const mesh = meshOf(t);
    const m = mesh.data;
    // Two points of the weapon, the farthest forward and one well behind it on the same limb.
    let tip = -1;
    for (let v = 0; v < mesh.count; v++) {
      const p = v * MESH_STRIDE;
      if (Math.floor(m[p + 19] + 0.0005) === LIMB.hold && m[p + 19] % 1 > 0.98 && (tip < 0 || m[p] > m[tip])) tip = p;
    }
    expect(tip).toBeGreaterThanOrEqual(0);
    let butt = -1;
    for (let v = 0; v < mesh.count; v++) {
      const p = v * MESH_STRIDE;
      if (Math.floor(m[p + 19] + 0.0005) !== LIMB.hold || m[p + 19] % 1 < 0.98) continue;
      if (m[p] < m[tip] - 0.25 && (butt < 0 || Math.abs(m[p + 1] - m[tip + 1]) < Math.abs(m[butt + 1] - m[tip + 1]))) butt = p;
    }
    expect(butt).toBeGreaterThanOrEqual(0);
    const slope = (aim: number, level: number, supine = false) => {
      const C = stanceWord(level, supine, 0, 0);
      const a = posed(m, tip, gaitWord(0, 0), poseWord(1, 0, aim, 0, 0), C);
      const b = posed(m, butt, gaitWord(0, 0), poseWord(1, 0, aim, 0, 0), C);
      return Math.atan2(a[1] - b[1], a[0] - b[0]);
    };
    const rest = Math.atan2(m[tip + 1] - m[butt + 1], m[tip] - m[butt]);
    for (const [level, supine] of [[0, false], [1, false], [2, false], [2, true]] as const) {
      expect(slope(0, level, supine)).toBeCloseTo(rest, 1);
      expect(slope(0.4, level, supine) - slope(0, level, supine)).toBeCloseTo(0.4, 1);
    }
  });

  it('turns the legs to the way walked and not the body', () => {
    const { m, count } = rigged();
    const foot = nearest(m, count, LIMB.legL, [0, 0, -0.1]);
    const nose = nearest(m, count, LIMB.upperFree, [0.1, 1.65, 0]);
    const span = (C: number) => {
      let x = 0;
      let z = 0;
      for (let i = 0; i < 32; i++) {
        const p = posed(m, foot, gaitWord(speedQ(2), i / 32), POSE_MARK, C);
        x = Math.max(x, Math.abs(p[0]));
        z = Math.max(z, Math.abs(p[2] + 0.1));
      }
      return [x, z];
    };
    const ahead = span(stanceWord(0, false, 0, 0));
    const aside = span(stanceWord(0, false, Math.PI / 2, 0));
    expect(ahead[0]).toBeGreaterThan(0.3);
    expect(aside[1]).toBeGreaterThan(0.3);
    expect(aside[0]).toBeLessThan(0.15);
    expect(posed(m, nose, gaitWord(0, 0), POSE_MARK, stanceWord(0, false, Math.PI / 2, 0))[2]).toBeCloseTo(posed(m, nose, gaitWord(0, 0), POSE_MARK, 0)[2], 5);
  });

  it('turns the head to the aim', () => {
    const { m, count } = rigged();
    const nose = nearest(m, count, LIMB.upperFree, [0.1, 1.65, 0]);
    const up = posed(m, nose, gaitWord(0, 0), poseWord(1, 0, 0.5, 0, 0));
    const down = posed(m, nose, gaitWord(0, 0), poseWord(1, 0, -0.5, 0, 0));
    expect(up[1]).toBeGreaterThan(down[1]);
  });
});

describe('people: team colour', () => {
  it('washes a model person with the team by the setting, keeps a built uniform', () => {
    const { m } = rigged();
    const batch = (team: 0 | 1 | 2): number[] => {
      const d = new Float32Array(16);
      d.set([0, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, gaitWord(0, 0), 0, 0, 1, poseWord(team, 0, 0, 0, 0)]);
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

  it('walks and runs level at any speed: no lunges, a foot down in every step, none under the ground', () => {
    const t = CATALOG.soldier.build();
    t.rig ??= syntheticRig(t) ?? undefined;
    const m = meshOf(t);
    const D = m.data;
    const all = Array.from({ length: m.count }, (_, v) => v * MESH_STRIDE);
    const head = all.reduce((a, p) => (D[p + 1] > D[a + 1] ? p : a), 0);
    const soles = all.filter((p) => D[p + 1] < 0.05 && D[p + KIND_AT] === PERSON_KIND);
    expect(soles.length).toBeGreaterThan(20);
    const out = [0, 0, 0];
    const y = (p: number, A: number) => {
      articulate(D, p, D[p], D[p + 1], D[p + 2], A, poseWord(1, 0, 0, 0, 0), true, out, 0, stanceWord(0, false, 0, 0));
      return out[1];
    };
    for (const v of [0.6, 1.4, 2.5, 4, 6.35, 9, 14]) {
      let [lo, hi, under, highest] = [9, 0, 9, 0];
      for (let i = 0; i < 48; i++) {
        const A = gaitWord(speedQ(v), i / 48);
        const h = y(head, A);
        lo = Math.min(lo, h);
        hi = Math.max(hi, h);
        const low = Math.min(...soles.map((p) => y(p, A)));
        under = Math.min(under, low);
        highest = Math.max(highest, low);
      }
      expect(hi - lo, `${v} m/s: the head goes up and down`).toBeLessThan(0.1);
      expect(D[head + 1] - lo, `${v} m/s: lower than standing`).toBeLessThan(0.13);
      expect(under, `${v} m/s: feet under the ground`).toBeGreaterThan(-0.05);
      expect(under, `${v} m/s: a foot comes down`).toBeLessThan(0.03);
      expect(highest, `${v} m/s: off the ground between two steps`).toBeLessThan(v > 10 ? 0.32 : v > 3 ? 0.25 : 0.06);
    }
  });
});
