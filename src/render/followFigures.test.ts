/**
 * The follow camera among people: a made-up corridor with the unit followed, a person standing in the way and a wall
 * close behind. The camera stays behind the shoulder when a wall pulls it in (it used to sink to the knees: it turned
 * about the feet), and the person in the way is cut out of the figures like the level, never the unit followed.
 */

import { describe, expect, it } from 'vitest';
import { FIGURE_CUT_CLEAR_M, FOLLOW_CUT_LANES, figureCutFor, followCutAway, relativeCut } from './followCut';
import { PULL_MIN_M, clearDistance, followEye, followPivotM, FollowPull } from './followPull';
import { figureGlslFs, figureWgsl } from './figureShaders';
import { FRAME_AT, FRAME_WORDS } from './native/framePacket';

/** One unit a metre; the followed person stands at the origin, looking down -z; the camera behind them, +z. */
const feet = [0, 0, 0];
const pitch = -0.3;
const way = [0, -Math.sin(pitch), Math.cos(pitch)];

function eyeAt(back: number, shape = 'person'): number[] {
  const out = [0, 0, 0];
  followEye(feet, followPivotM(shape), 1, way, back, out);
  return out;
}

/** Points over a standing person's body at (x, z), feet to head, shoulders wide, a rifle held out ahead. */
function body(x: number, z: number, ahead = -1): number[][] {
  const pts: number[][] = [];
  for (const y of [0.05, 0.5, 0.9, 1.3, 1.6, 1.75])
    for (const dx of [-0.25, 0, 0.25]) for (const dz of [-0.15, 0, 0.15]) pts.push([x + dx, y, z + dz]);
  for (const r of [0.2, 0.4, 0.6]) pts.push([x, 1.35, z + ahead * r]);
  return pts;
}

describe('the follow camera among people', () => {
  it('stays behind the shoulder when a wall pulls it in', () => {
    // A wall 0.9 m behind the person: the line from the pivot meets it a little way out.
    const want = 4;
    const back = clearDistance(0.9 / want, want, 1);
    expect(back).toBeLessThan(want);
    expect(back).toBeGreaterThanOrEqual(PULL_MIN_M);
    const e = eyeAt(back);
    // Upper chest to head height, not the knees it was at when the camera turned about the feet (0.2 m).
    expect(e[1]).toBeGreaterThan(1.2);
    expect(e[1]).toBeLessThan(1.9);
    // Far out it looks down from above, as before (same pitch), a pivot's height higher.
    expect(eyeAt(want)[1]).toBeCloseTo(followPivotM('person') + Math.sin(-pitch) * want, 6);
  });

  it('glides when the wall comes and goes', () => {
    const pull = new FollowPull();
    let last = pull.step(4, 4, 1 / 60, true);
    let maxJump = 0;
    for (let i = 0; i < 240; i++) {
      const clear = i > 30 && i < 150 ? 0.8 : 4;
      const d = pull.step(4, clear, 1 / 60);
      maxJump = Math.max(maxJump, Math.abs(eyeAt(d)[1] - eyeAt(last)[1]));
      last = d;
    }
    // A spring, quick in: under ten centimetres of height a frame at 60 frames a second, never a jump.
    expect(maxJump).toBeLessThan(0.1);
  });

  it('cuts the person in the way, never the one followed', () => {
    const e = eyeAt(4);
    const cut = figureCutFor(e, feet, 1, FIGURE_CUT_CLEAR_M.person, new Float32Array(FOLLOW_CUT_LANES))!;
    expect(cut).not.toBeNull();
    // The followed person (their rifle held out ahead, away from the camera, and their back towards it).
    for (const p of body(0, 0)) expect(followCutAway(cut, e, p[0], p[1], p[2])).toBe(false);
    // Facing the camera, the rifle towards it: still whole.
    for (const p of body(0, 0, 1)) expect(followCutAway(cut, e, p[0], p[1], p[2])).toBe(false);
    // Someone standing halfway between: their chest and head on the line of sight are cut.
    const mid = body(0, 2).filter((p) => p[1] > 1);
    expect(mid.some((p) => followCutAway(cut, e, p[0], p[1], p[2]))).toBe(true);
    // Their feet, and a person two metres to the side, stay.
    expect(followCutAway(cut, e, 0, 0.05, 2)).toBe(false);
    for (const p of body(2, 2)) expect(followCutAway(cut, e, p[0], p[1], p[2])).toBe(false);
  });

  it('stays clear of a vehicle by its size', () => {
    // A tank 7 m long followed from 12 m: its rear is never cut.
    const e = [0, 4, 12];
    const cut = figureCutFor(e, feet, 1, FIGURE_CUT_CLEAR_M.ground, new Float32Array(FOLLOW_CUT_LANES))!;
    for (const z of [0, 1.5, 3, 3.5]) for (const y of [0.5, 1.5, 2.5]) expect(followCutAway(cut, e, 0, y, z)).toBe(false);
    // A person standing 4 m behind the tank, in the camera's way, is cut.
    expect(followCutAway(cut, e, 0, 2.4, 7)).toBe(true);
  });

  it('cuts nothing when the camera is inside the reach', () => {
    expect(figureCutFor([0, 1.3, 0.5], feet, 1, FIGURE_CUT_CLEAR_M.person, new Float32Array(FOLLOW_CUT_LANES))).toBeNull();
  });

  it('moves with a camera-relative view', () => {
    const out = new Float32Array(4);
    relativeCut(Float32Array.of(10, 20, 30, 2), [1, 2, 3], out);
    expect(Array.from(out)).toEqual([9, 18, 27, 2]);
    relativeCut(null, [1, 2, 3], out);
    expect(Array.from(out)).toEqual([0, 0, 0, 0]);
  });

  it('is in every figure shader, at the lanes the scene uniform writes', () => {
    for (const skin of [false, true]) for (const surface of [false, true]) {
      expect(figureGlslFs(skin, surface)).toContain('if (followAway(vWorld)) discard;');
      expect(figureGlslFs(skin, surface)).toContain('uniform vec4 uFollowCut;');
      for (const guns of [false, true]) {
        const w = figureWgsl(skin, surface, guns);
        expect(w).toContain('if (followAway(in.world)) { discard; }');
        // viewProj 64 bytes, camera and cfg 16 each, 8 vec4 of the level's lanes: the follow lanes at float 56.
        const struct = w.slice(w.indexOf('struct SceneUniforms'), w.indexOf('};', w.indexOf('struct SceneUniforms')));
        expect(struct).toMatch(/level\s*:\s*array<vec4<f32>, 8>,\s*\/\/[^\n]*\n\s*follow\s*:\s*vec4<f32>/);
      }
    }
  });

  it('rides in the native frame packet after the level cut', () => {
    expect(FRAME_AT.figureCut).toBe(FRAME_AT.followCut + 8);
    expect(FRAME_WORDS).toBeGreaterThanOrEqual(FRAME_AT.figureCut + 4);
  });
});
