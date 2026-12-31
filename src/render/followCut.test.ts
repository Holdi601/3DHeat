import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FOLLOW_CUT_LANES,
  FOLLOW_CUT_MAX_M,
  FOLLOW_CUT_MIN_M,
  FOLLOW_CUT_SHARE,
  FOLLOW_CUT_WIDEST,
  FIGURE_CUT_LANES,
  NO_FOLLOW_CUT,
  OpeningGlide,
  figureCutFor,
  followCutAway,
  followCutFor,
  followCutGap,
  frameFollowCut,
  ownOpening,
  parallelCutFor,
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
    // What touches their chest.
    expect(followCutAway(c, eye, 0, 0.9, 0.1)).toBe(false);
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

  it('opens as wide as the unit is: the tail and the nose of a plane between trees', () => {
    const from = [0, 12, 30];
    const small = followCutFor(from, unit, 1, 1, new Float32Array(4))!;
    const plane = followCutFor(from, unit, 1, 1, new Float32Array(4), 1, 10, Math.tan(Math.PI / 6))!;
    // A tree on the line from the camera to the nose, 8 m to the side.
    const at = [8 * 0.8, 0.9 + (12 - 0.9) * 0.2, 30 * 0.2];
    expect(followCutAway(small, from, at[0], at[1], at[2])).toBe(false);
    expect(followCutAway(plane, from, at[0], at[1], at[2])).toBe(true);
  });

  it('stays inside the picture however near the camera is: no hole torn open at its edge', () => {
    const half = Math.tan((60 * Math.PI) / 360);
    for (const d of [0.9, 1.5, 4, 12, 60, 400]) {
      for (const reach of [0.5, 5, 12, 80]) {
        const from = [0, 0.9, d];
        const c = followCutFor(from, unit, 1, 1, new Float32Array(4), 1, reach, half)!;
        const far = Math.hypot(c[0], c[1] - 0.9, c[2] - d);
        expect(c[3] / far).toBeLessThan(half * 0.81);
        expect(-parallelCutFor([0, 200, 0], unit, 1, new Float32Array(4), reach, d)![3]).toBeLessThan(d * 0.81);
      }
    }
  });

  it('does not jump from one step of the camera to the next, near or far', () => {
    const half = Math.tan(Math.PI / 6);
    let was = 0;
    for (let d = 1; d < 300; d *= 1.02) {
      const from = [0, 0.9 + d * 0.5, d];
      const c = followCutFor(from, unit, 1, 1, new Float32Array(4), 1, 5, half)!;
      const seen = c[3] / Math.hypot(c[0], c[1] - from[1], c[2] - d);
      if (was) expect(Math.abs(seen / was - 1)).toBeLessThan(0.03);
      was = seen;
    }
  });

  it('leaves the ground in front of a tank, though the opening is as wide as the tank', () => {
    const reach = 5;
    const half = Math.tan(Math.PI / 6);
    for (const [y, d] of [[4, 22], [12, 20], [40, 40], [2, 60]]) {
      const from = [0, y, d];
      const c = followCutFor(from, unit, 1, 1, new Float32Array(FOLLOW_CUT_LANES), 1, reach, half)!;
      const bare = followCutFor(from, unit, 1, 1, new Float32Array(4), 1, reach, half)!;
      let torn = 0;
      for (let z = 0; z < d; z += 0.25) {
        for (const x of [0, 2, 4]) {
          // Flat ground, and ground with a bump on it.
          expect(followCutAway(c, from, x, 0, z)).toBe(false);
          expect(followCutAway(c, from, x, 0.2, z)).toBe(false);
          if (followCutAway(bare, from, x, 0, z)) torn++;
        }
      }
      if (y < 5) expect(torn).toBeGreaterThan(0);
      // A tree half way, on the line to the hull and on the line to the tracks.
      expect(followCutAway(c, from, 0, y / 2 + 0.6, d / 2)).toBe(true);
      expect(followCutAway(c, from, 0, (y + 0.5) / 2, d / 2)).toBe(true);
    }
    // A hill between the camera and the tank hides it: that is opened.
    const c = followCutFor([0, 4, 60], unit, 1, 1, new Float32Array(FOLLOW_CUT_LANES), 1, reach, half)!;
    expect(followCutAway(c, [0, 4, 60], 0, 3, 30)).toBe(true);
    expect(followCutAway(c, [0, 4, 60], 0, 1, 30)).toBe(false);
  });

  it('opens the bushes in front of a tank from low behind it, all but the lowest of its sides', () => {
    const [reach, high] = [3.5, 2.4];
    const from = [0, 4.5, 22];
    const c = followCutFor(from, unit, 1, 1, new Float32Array(FOLLOW_CUT_LANES), 1, reach, Math.tan(Math.PI / 6))!;
    let shows = 0, all = 0;
    for (let x = -3.4; x <= 3.4; x += 0.2) for (let y = 0.1; y < high; y += 0.1) {
      // Leaves all the way along the line of sight to this place on its hull.
      let hidden = false;
      for (let t = 0.1; t < 0.95; t += 0.02) hidden ||= !followCutAway(c, from, x * t, from[1] + (y - from[1]) * t, from[2] * (1 - t));
      all++;
      if (!hidden) shows++;
    }
    expect(shows / all).toBeGreaterThan(0.7);
  });

  it('from above opens the bush someone stands in and the crown over a tank\'s far end, down to the ground', () => {
    const cutAt = (from: number[], reach: number) => followCutFor(from, unit, 1, 1, new Float32Array(FOLLOW_CUT_LANES), 1, reach, Math.tan(Math.PI / 6))!;
    for (const from of [[0, 34, 6], [0, 35, 0], [0, 20, 20]]) {
      const c = cutAt(from, 0.5);
      expect(followCutAway(c, from, 0, 0.8, 0.2)).toBe(true);
      const t = cutAt(from, 5);
      expect(followCutAway(t, from, 0, 3, -3)).toBe(true);
      // The ground stays everywhere, under them and round them.
      for (let z = -8; z <= 8; z++) for (const x of [0, 3]) for (const cut of [c, t]) expect(followCutAway(cut, from, x, 0.1, z)).toBe(false);
    }
    // From its own height a wall behind it stays.
    expect(followCutAway(cutAt([0, 1.5, 22], 5), [0, 1.5, 22], 0, 1.5, -1)).toBe(false);
  });

  it('leaves the hillside a tank stands on, from every side and height', () => {
    const half = Math.tan(Math.PI / 6);
    for (const slope of [0.1, 0.28]) for (const turn of [0, 1, 2, 3, 4, 5]) for (const [y, d] of [[8, 22], [20, 20], [60, 10], [150, 40]]) {
      // The ground rises along x; the camera goes round.
      const from = [Math.sin(turn) * d, y, Math.cos(turn) * d];
      const ground = (x: number) => x * slope;
      if (from[1] < ground(from[0]) + 2) continue;
      const c = followCutFor(from, unit, 1, 1, new Float32Array(FOLLOW_CUT_LANES), 1, 5, half)!;
      for (let x = -30; x <= 30; x += 1.5) for (let z = -30; z <= 30; z += 1.5) {
        // Ground between the camera and the tank that stands in the line of sight to it is a hill in the way.
        const t = (x * from[0] + z * from[2]) / (d * d);
        if (t > 0 && ground(x) > y * t) continue;
        expect(followCutAway(c, from, x, ground(x), z), `${slope} ${turn} ${y} at ${x} ${z}`).toBe(false);
      }
    }
  });

  it('the same upside down (a mirrored view)', () => {
    const c = followCutFor([0, -4, 22], unit, 1, 1, new Float32Array(FOLLOW_CUT_LANES), -1, 5, 0.577)!;
    for (let z = 0; z < 22; z += 0.5) expect(followCutAway(c, [0, -4, 22], 0, 0, z)).toBe(false);
    expect(followCutAway(c, [0, -4, 22], 0, -2.6, 11)).toBe(true);
  });

  it('is a tube in a parallel view: a tree over the unit goes from its top to its foot, also one higher than the camera', () => {
    const over = [0, 14, 0];
    const c = frameFollowCut(1, true, over, unit, 1, new Float32Array(FOLLOW_CUT_LANES), 0.5, 20)!;
    for (const y of [1, 5, 13, 20, 40]) {
      expect(followCutAway(c, over, 0, y, 0)).toBe(true);
      expect(followCutAway(c, over, 1.5, y + 4, 0)).toBe(true);
      expect(followCutAway(c, over, 2.5, y, 0)).toBe(false);
    }
    // The ground it stands on stays.
    expect(followCutAway(c, over, 0, 0.1, 0)).toBe(false);
  });

  it('is set only while someone is followed, into the lanes kept for it', () => {
    const out = new Float32Array(4);
    expect(frameFollowCut(0, false, eye, unit, 1, out)).toBeNull();
    expect(frameFollowCut(0, true, eye, unit, 1, out, 1, 10)).toBeNull();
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
    expect(MESH_FS).toContain('if (uFollowCut.w == 0.0) return 1e20;');
    expect(MESH_WGSL).toContain('if (u.follow.w == 0.0) { return 1e20; }');
  });

  it('makes the same test as followCutGap', () => {
    // The one line that decides, the same in both languages and in the mirror.
    expect(MESH_FS).toContain('float side = length(q - d * t) - (uFollowCut.w > 0.0 ? uFollowCut.w * t : -uFollowCut.w);');
    expect(MESH_WGSL).toContain('let side = length(q - d * t) - select(-u.follow.w, u.follow.w * t, u.follow.w > 0.0);');
    expect(readFileSync('src/render/followCut.ts', 'utf8')).toContain('Math.hypot(qx - dx * t, qy - dy * t, qz - dz * t) - (cut[3] > 0 ? cut[3] * t : -cut[3])');
    // And what of the ground stays.
    const rest = (keep: string) => [`${keep}.y + max(0.0, 0.4 * aside - ${keep}.z) + 0.4 * max(0.0, ahead - h) + max(${keep}.z + min(toward, 0.0), toward);`, `toward = min(0.4, -${keep}.y / h) * max(0.0, h - ahead);`];
    for (const line of rest('uFollowKeep')) expect(MESH_FS).toContain(line);
    for (const line of rest('u.followKeep')) expect(MESH_WGSL).toContain(line);
    expect(readFileSync('src/render/followCut.ts', 'utf8')).toContain('cut[5] + Math.max(0, FOLLOW_CUT_RISE * aside - cut[6]) + FOLLOW_CUT_RISE * Math.max(0, ahead - h) + Math.max(cut[6] + Math.min(toward, 0), toward);');
  });

  it('leaves no pattern of dots: no test of a pixel place', () => {
    const src = readFileSync('src/render/followCut.ts', 'utf8');
    expect(src).not.toMatch(/gl_FragCoord|@builtin\(position\)/);
  });

  it('the scene uniform has room for its lanes on both sides of the native bridge', () => {
    // mat4 + twelve vec4s, one slot of 256 bytes: the mesh struct with the follow cut last, at float 56.
    const ts = readFileSync('src/render/webgpu/renderer.ts', 'utf8');
    expect(ts).toContain('const SCENE_UNIFORM_BYTES = 64 + 16 * 12;');
    expect(ts).toContain('if (params.followCut) u.set(params.followCut, 56);');
    expect(readFileSync('native/crates/viewport/src/renderer.rs', 'utf8')).toContain('const SCENE_UNIFORM_BYTES: usize = 64 + 16 * 12;');
    expect(readFileSync('native/crates/viewport/src/figures.rs', 'utf8')).toContain('pub const SCENE_UNIFORM_BYTES: u64 = 64 + 16 * 11;');
    const struct = MESH_WGSL.slice(MESH_WGSL.indexOf('struct MeshUniforms {'), MESH_WGSL.indexOf('};', MESH_WGSL.indexOf('struct MeshUniforms {')));
    const vec4s = (struct.match(/: vec4<f32>,/g) ?? []).length;
    expect(64 + 16 * vec4s).toBe(256);
    expect(struct.trim().split('\n').filter((l) => /: (vec4|mat4x4)/.test(l)).pop()).toContain('follow');
  });

  it('the native plain depth shader strips exactly the lines it names', () => {
    const rs = readFileSync('native/crates/viewport/src/occlusion.rs', 'utf8');
    for (const line of ['  if (followAway(in.world)) { discard; }\\n', '  shadeOut = shadeOut * (1.0 - 0.45 * followEdge(in.world, max(length(dp1), length(dp2))));\\n']) {
      expect(rs).toContain(line);
      expect(MESH_NATIVE_WGSL.split(line.replace('\\n', '\n')).length - 1).toBe(1);
    }
    // And the plain pipelines stand aside while the cut is on.
    expect(readFileSync('native/crates/viewport/src/renderer.rs', 'utf8')).toContain('p.flag(F_CUT_LEVEL_ON) || p.follow_cut()[3] != 0.0');
  });

  it('the frame packet carries it to the native viewport', () => {
    expect(FRAME_AT.followCut).toBeGreaterThan(0);
    expect(FRAME_AT.followCut + 4).toBeLessThanOrEqual(FRAME_WORDS);
  });
});

describe('the size of the opening as the viewer sets it', () => {
  const half = Math.tan(Math.PI / 6);
  const lanes = () => new Float32Array(FOLLOW_CUT_LANES);
  /** The circle's width on the screen as a share of the picture's height. */
  const onScreen = (c: Float32Array, from: number[], h: number) => Math.abs(c[3]) / (Math.hypot(c[0] - from[0], c[1] - from[1], c[2] - from[2]) * h);

  it('is the same share of the picture from every distance, at every zoom and for every unit', () => {
    for (const share of [0.02, 0.2, 0.5, FOLLOW_CUT_WIDEST])
      for (const d of [2, 8, 60, 900])
        for (const h of [half, half / 4])
          for (const reach of [0, 5]) {
            const from = [0, 0.3 * d, d];
            expect(onScreen(frameFollowCut(1, false, from, unit, 1, lanes(), reach, h, share)!, from, h)).toBeCloseTo(share, 4);
            const f = figureCutFor(from, unit, 1, 0.5, new Float32Array(FIGURE_CUT_LANES), 1, h, share);
            expect(onScreen(f!, from, h)).toBeCloseTo(share, 4);
          }
    // A parallel view: a tube of that share of its height, whatever the height.
    for (const tall of [5, 400]) expect(frameFollowCut(1, true, [0, 100, 0], unit, 1, lanes(), 5, tall, 0.5)![3]).toBeCloseTo(-0.5 * tall, 3);
  });

  it('cuts nothing at 0, neither the level nor the figures', () => {
    for (const parallel of [false, true]) expect(frameFollowCut(1, parallel, eye, unit, 1, lanes(), 0, half, 0)).toBeNull();
    expect(figureCutFor(eye, unit, 1, 0.5, lanes(), 1, half, 0)).toBeNull();
  });

  it('by itself is as it always was, and says how wide that is', () => {
    for (const d of [3, 20, 300]) for (const reach of [0, 5]) {
      const from = [0, 0.3 * d, d];
      const c = frameFollowCut(1, false, from, unit, 1, lanes(), reach, half)!;
      expect(c).toEqual(followCutFor(from, unit, 1, 1, lanes(), 1, reach, half));
      expect(onScreen(c, from, half)).toBeCloseTo(ownOpening(1, false, from, unit, 1, reach, half), 4);
    }
    expect(ownOpening(1, true, [0, 50, 0], unit, 1, 0, 10)).toBeCloseTo(-parallelCutFor([0, 50, 0], unit, 1, lanes(), 0, 10)![3] / 10, 5);
  });

  it('glides to a new size in a moment and then asks for no more frames', () => {
    const g = new OpeningGlide();
    let at = 1000;
    const next = (goal: number | null) => g.step(goal, 0.28, (at += 16));
    // The size it starts with is there at once.
    expect(next(0.6)).toBe(0.6);
    expect(g.moving).toBe(false);
    let was = 0.6, frames = 0;
    for (let v = next(0.1); g.moving; v = next(0.1)) {
      expect(v!).toBeLessThan(was);
      expect(was - v!).toBeLessThan(0.2);
      was = v!;
      frames++;
    }
    expect(frames).toBeGreaterThan(5);
    expect(frames).toBeLessThan(25);
    expect(next(0.1)).toBe(0.1);
    // Back to the size by itself, from the size drawn to the one it has.
    const v = next(null)!;
    expect(v).toBeGreaterThan(0.1);
    expect(v).toBeLessThan(0.28);
    while (g.moving) next(null);
    expect(next(null)).toBeNull();
    // Down to off it closes, and is off then.
    expect(next(0)!).toBeGreaterThan(0);
    while (g.moving) next(0);
    expect(next(0)).toBe(0);
    g.rest();
    expect(next(0.5)).toBe(0.5);
  });
});
