import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FOLLOW_CUT_LANES,
  FOLLOW_CUT_MAX_M,
  FOLLOW_CUT_MIN_M,
  FOLLOW_CUT_SHARE,
  NO_FOLLOW_CUT,
  followCutAway,
  followCutFor,
  followCutGap,
  frameFollowCut,
} from './followCut';
import { MESH_FS, WIRE_FS } from './webgl2/shaders';
import { MESH_NATIVE_WGSL, MESH_WGSL, WIRE_WGSL } from './webgpu/shaders';
import { FRAME_AT, FRAME_WORDS } from './native/framePacket';

/** A person standing at the origin, followed from 4 m behind (+z) and a little above, one unit a metre. */
const unit = [0, 0, 0];
const eye = [0, 1.2, 4];
const cut = () => followCutFor(eye, unit, 1, 1, new Float32Array(FOLLOW_CUT_LANES))!;

describe('the follow cut', () => {
  it('cuts the wall between the camera and the person', () => {
    const c = cut();
    // A wall across the view at z = 2: on the line of sight to the chest, and a little to the side of it.
    expect(followCutAway(c, eye, 0, 1.05, 2)).toBe(true);
    expect(followCutAway(c, eye, 0.2, 1.1, 2)).toBe(true);
    // Right behind the camera's lens and right in front of the person's chest.
    expect(followCutAway(c, eye, 0, 1.19, 3.9)).toBe(true);
    expect(followCutAway(c, eye, 0, 0.95, 0.9)).toBe(true);
  });

  it('leaves what lies outside the cone', () => {
    const c = cut();
    // The same wall a metre and a half to the side, and the floor and ceiling of the corridor.
    expect(followCutAway(c, eye, 1.5, 1.05, 2)).toBe(false);
    expect(followCutAway(c, eye, 0, 0, 2)).toBe(false);
    expect(followCutAway(c, eye, 0, 2.6, 2)).toBe(false);
    // The floor the person stands on.
    for (const z of [-0.5, 0, 0.5, 1, 1.5]) expect(followCutAway(c, eye, 0, 0, z)).toBe(false);
  });

  it('never opens the ground before the unit, from any distance and height (a Dota hero seen from 22 m stood on a black hole)', () => {
    for (const up of [1, -1]) for (const d of [3, 8, 22, 60, 300]) for (const pitch of [2, 10, 32, 60, 85]) {
      const a = (pitch * Math.PI) / 180;
      const from = [0, up * d * Math.sin(a), d * Math.cos(a)];
      if (d * Math.sin(a) < 0.2) continue;
      const c = followCutFor(from, unit, 1, 1, new Float32Array(FOLLOW_CUT_LANES), up)!;
      for (let k = 0; k <= 40; k++) for (const x of [0, 0.1 * d]) expect(followCutAway(c, from, x, 0, (k / 40) * from[2]), `${d} m, ${pitch} degrees, ${k}`).toBe(false);
      // A wall two metres before them still opens at their chest.
      if (d >= 8 && pitch <= 32) expect(followCutAway(c, from, 0, up * (0.9 + 2 * Math.tan(a)), 2)).toBe(true);
    }
  });

  it('cuts nothing beyond the person, nor behind the camera', () => {
    const c = cut();
    // The wall right behind them, and anything further on along the line of sight.
    expect(followCutAway(c, eye, 0, 0.9, -0.3)).toBe(false);
    expect(followCutAway(c, eye, 0, 0.8, -5)).toBe(false);
    // Just in front of them: they may stand against a wall, which stays.
    expect(followCutAway(c, eye, 0, 0.9, 0.3)).toBe(false);
    // Behind the camera.
    expect(followCutAway(c, eye, 0, 1.25, 5)).toBe(false);
    expect(followCutGap(c, eye, 0, 1.25, 5)).toBe(Infinity);
  });

  it('cuts nothing while nobody is followed', () => {
    for (const none of [null, undefined, NO_FOLLOW_CUT]) {
      expect(followCutAway(none, eye, 0, 1.05, 2)).toBe(false);
      expect(followCutGap(none, eye, 0, 1.05, 2)).toBe(Infinity);
    }
    expect(NO_FOLLOW_CUT[3]).toBe(0);
  });

  it('is one circle on the screen: the radius grows with the distance from the camera', () => {
    const c = cut();
    const d = Math.hypot(eye[0] - c[0], eye[1] - c[1], eye[2] - c[2]);
    const along = (t: number) => [eye[0] + (c[0] - eye[0]) * t, eye[1] + (c[1] - eye[1]) * t, eye[2] + (c[2] - eye[2]) * t];
    for (const t of [0.1, 0.5, 0.9]) {
      const p = along(t);
      // Straight out along x, across the axis.
      expect(followCutGap(c, eye, p[0] + c[3] * t * 0.99, p[1], p[2])).toBeLessThan(0);
      expect(followCutGap(c, eye, p[0] + c[3] * t * 1.01, p[1], p[2])).toBeGreaterThan(0);
    }
    expect(c[3] / d).toBeGreaterThan(0);
  });

  it('is at least shoulders wide at the person, and wider further off, up to the size of what is followed', () => {
    const near = followCutFor(eye, unit, 1, 1, new Float32Array(4))!;
    const far = followCutFor([0, 10, 40], unit, 1, 1, new Float32Array(4))!;
    expect(near[3]).toBeGreaterThan(FOLLOW_CUT_MIN_M * 0.5);
    expect(far[3]).toBeGreaterThan(near[3] * 2);
    expect(far[3]).toBeLessThanOrEqual(FOLLOW_CUT_MAX_M);
    // A tank (five metres of its own).
    const tank = followCutFor([0, 10, 40], unit, 1, 1, new Float32Array(4), 1, 5)!;
    expect(tank[3]).toBeGreaterThan(5);
    expect(tank[3]).toBeLessThan(FOLLOW_CUT_SHARE * 42);
    // A jet's figure at ten times true size, in centimetres: all of it scales.
    const big = followCutFor([0, 120 * 100, 400 * 100], unit, 10, 100, new Float32Array(4))!;
    expect(big[3]).toBeGreaterThan(FOLLOW_CUT_MIN_M * 10 * 100 * 0.5);
  });

  it('none from inside the unit (a cockpit), nor from anything not finite', () => {
    expect(followCutFor([0, 0.9, 0.1], unit, 1, 1, new Float32Array(4))).toBeNull();
    expect(followCutFor([NaN, 0, 0], unit, 1, 1, new Float32Array(4))).toBeNull();
  });

  it('aims at the chest on the side up is: a view mirrored upside down too', () => {
    const c = followCutFor([0, -1.2, 4], unit, 1, 1, new Float32Array(4), -1)!;
    expect(c[1]).toBeLessThan(0);
    expect(followCutAway(c, [0, -1.2, 4], 0, -1.05, 2)).toBe(true);
    expect(followCutAway(c, [0, -1.2, 4], 0, 0, 1)).toBe(false);
  });

  it('is set only while someone is followed, in a perspective view, into the lanes kept for it', () => {
    const out = new Float32Array(4);
    expect(frameFollowCut(0, false, eye, unit, 1, out)).toBeNull();
    expect(frameFollowCut(1, true, eye, unit, 1, out)).toBeNull();
    const c = frameFollowCut(1, false, eye, unit, 1, out);
    expect(c).toBe(out);
    expect(out[3]).toBeGreaterThan(0);
  });

  it('the engine says it every frame: nobody until a follow says so, and passes it to the renderers', () => {
    const src = readFileSync('src/render/engine.ts', 'utf8');
    expect(src).toContain('this.followAimSize = 0;');
    expect(src).toContain('followCut: this.followCutNow(),');
    // No new array a frame.
    expect(src).toMatch(/private readonly followCutLanes = new Float32Array\(FOLLOW_CUT_LANES\);/);
  });
});

describe('the follow cut in the shaders', () => {
  it('drops the level inside it in every level program, WebGL2 and WebGPU', () => {
    expect(MESH_FS).toContain('if (followAway(vWorld)) discard;');
    expect(WIRE_FS).toContain('if (followAway(vWorld)) discard;');
    expect(WIRE_FS).toContain('uniform vec3  uCameraPos;');
    for (const s of [MESH_WGSL, MESH_NATIVE_WGSL, WIRE_WGSL]) {
      expect(s).toContain('if (followAway(in.world)) { discard; }');
      expect(s).toContain('follow   : vec4<f32>,');
    }
  });

  it('cuts nothing in a program nobody told of it: a zero radius', () => {
    expect(MESH_FS).toContain('if (uFollowCut.w <= 0.0) return 1e20;');
    expect(MESH_WGSL).toContain('if (u.follow.w <= 0.0) { return 1e20; }');
  });

  it('makes the same test as followCutGap', () => {
    // The one line that decides, the same in both languages and in the mirror.
    expect(MESH_FS).toContain('return length(q - d * t) - uFollowCut.w * t;');
    expect(MESH_WGSL).toContain('return length(q - d * t) - u.follow.w * t;');
    expect(readFileSync('src/render/followCut.ts', 'utf8')).toContain('Math.hypot(qx - dx * t, qy - dy * t, qz - dz * t) - cut[3] * t');
  });

  it('leaves no pattern of dots: no test of a pixel place', () => {
    const src = readFileSync('src/render/followCut.ts', 'utf8');
    expect(src).not.toMatch(/gl_FragCoord|@builtin\(position\)/);
  });

  it('the scene uniform has room for its lanes on both sides of the native bridge', () => {
    // mat4 + eleven vec4s: the mesh struct with the follow cut last, at float 56.
    const ts = readFileSync('src/render/webgpu/renderer.ts', 'utf8');
    expect(ts).toContain('const SCENE_UNIFORM_BYTES = 64 + 16 * 11;');
    expect(ts).toContain('u.set(params.followCut ?? NO_FOLLOW_CUT, 56);');
    expect(readFileSync('native/crates/viewport/src/renderer.rs', 'utf8')).toContain('const SCENE_UNIFORM_BYTES: usize = 64 + 16 * 11;');
    expect(readFileSync('native/crates/viewport/src/figures.rs', 'utf8')).toContain('pub const SCENE_UNIFORM_BYTES: u64 = 64 + 16 * 11;');
    const struct = MESH_WGSL.slice(MESH_WGSL.indexOf('struct MeshUniforms {'), MESH_WGSL.indexOf('};', MESH_WGSL.indexOf('struct MeshUniforms {')));
    const vec4s = (struct.match(/: vec4<f32>,/g) ?? []).length;
    expect(64 + 16 * vec4s).toBe(64 + 16 * 11);
    expect(struct.trim().split('\n').filter((l) => /: (vec4|mat4x4)/.test(l)).pop()).toContain('follow');
  });

  it('the native plain depth shader strips exactly the lines it names', () => {
    const rs = readFileSync('native/crates/viewport/src/occlusion.rs', 'utf8');
    for (const line of ['  if (followAway(in.world)) { discard; }\\n', '  shadeOut = shadeOut * (1.0 - 0.45 * followEdge(in.world, max(length(dp1), length(dp2))));\\n']) {
      expect(rs).toContain(line);
      expect(MESH_NATIVE_WGSL.split(line.replace('\\n', '\n')).length - 1).toBe(1);
    }
    // And the plain pipelines stand aside while the cut is on.
    expect(readFileSync('native/crates/viewport/src/renderer.rs', 'utf8')).toContain('p.flag(F_CUT_LEVEL_ON) || p.follow_cut()[3] > 0.0');
  });

  it('the frame packet carries it to the native viewport', () => {
    expect(FRAME_AT.followCut).toBeGreaterThan(0);
    expect(FRAME_AT.followCut + 4).toBeLessThanOrEqual(FRAME_WORDS);
  });
});
