import { describe, expect, it } from 'vitest';
import { figureGlslVs, figureWgsl } from '../render/figureShaders';
import { shaderFunctions } from '../render/shaderRun';
import { bakePoses, clipMesh, CLIP_KIND, POSE_ROW, POSE_WORDS, readSkeleton, type PoseSet } from './clipFigure';
import { clipIndex, readClips } from './clips';
import { clipArticulate, clipPoses, clipWords, poseTexel, type ClipState } from './clipWords';
import { MESH_STRIDE, meshOf } from './instances';
import { JOINTS, lanternClips, lanternModel, LANTERN_FACTS } from './lantern.testkit';
import { buildMeshFigure, type MeshFigureData } from './meshfig';
import { figureFromModelGlb } from './modelpack';

const model = lanternModel();
const file = lanternClips();
const facts = clipIndex(LANTERN_FACTS)!.names;
const made = (scale = 1) => {
  const skeleton = readSkeleton(model, scale)!;
  const set = bakePoses(skeleton, readClips(file.slice().buffer as ArrayBuffer), facts)!;
  const built = meshOf(buildMeshFigure(figureFromModelGlb(model, scale) as MeshFigureData));
  return { skeleton, set, built, mesh: clipMesh(built.data, built.count, skeleton)! };
};
const { set, built, mesh } = made();
const state = (more: Partial<ClipState> = {}): ClipState => ({ time: 0, speed: 0, gone: 0, dead: NaN, actions: [], person: 0, ...more });
const drawn = (s: ClipState, m = mesh, ps: PoseSet = set): number[][] => {
  const w = clipWords(0, clipPoses(ps, s)!, 0);
  const out = [0, 0, 0];
  return Array.from({ length: built.count }, (_, v) => {
    const o = v * MESH_STRIDE;
    clipArticulate(m, o, [m[o], m[o + 1], m[o + 2]], w.up, w.yaw, w.pitch, true, ps.data, out);
    return [...out];
  });
};
const at = (v: number, m = built.data) => Array.from(m.subarray(v * MESH_STRIDE, v * MESH_STRIDE + 3));
const furthest = (a: number[][], b: number[][]) => Math.max(...a.map((x, i) => Math.hypot(x[0] - b[i][0], x[1] - b[i][1], x[2] - b[i][2])));
const stands = Array.from({ length: built.count }, (_, v) => at(v));
const lampAt = stands.map((p) => p[1] > 1.2);

describe('a figure moved by its own clips', () => {
  it('stands in its idle pose exactly as its model does, at any scale', () => {
    expect(mesh[12]).toBe(CLIP_KIND);
    expect(furthest(drawn(state()), stands)).toBeLessThan(2e-3);
    const big = made(2);
    expect(furthest(drawn(state(), big.mesh, big.set), stands.map((p) => p.map((x) => 2 * x)))).toBeLessThan(4e-3);
  });

  it('runs by the metres gone: the same place, the same pose', () => {
    const a = drawn(state({ speed: 3, gone: 0.6, time: 7 }));
    expect(furthest(a, stands)).toBeGreaterThan(0.4);
    // One round is 3 m/s for 0.8 s: 2.4 m.
    expect(furthest(drawn(state({ speed: 3, gone: 3, time: 7 })), a)).toBeLessThan(2e-3);
  });

  it('keeps running while the lamp alone casts, and is back after it', () => {
    const run = { speed: 3, gone: 0.6 };
    const cast = [{ kind: 'cast' as const, time: 10, ability: 'ember_ring' }];
    const [without, casting] = [drawn(state({ ...run, time: 9.9 })), drawn(state({ ...run, time: 9.9, actions: cast }))];
    const stilt = stands.map((p, v) => (p[1] < 0.1 ? v : -1)).filter((v) => v >= 0);
    for (const v of stilt) expect(Math.hypot(...casting[v].map((x, i) => x - without[v][i]))).toBeLessThan(2e-3);
    expect(Math.max(...casting.filter((_, v) => lampAt[v]).map((p, i) => Math.hypot(...p.map((x, k) => x - without.filter((_q, v) => lampAt[v])[i][k]))))).toBeGreaterThan(0.2);
    // The cast goes off 0.4 s into its clip of 1 s.
    expect(clipPoses(set, state({ time: 9.59, actions: cast }))!.wc).toBe(0);
    expect(clipPoses(set, state({ time: 10, actions: cast }))!.wc).toBe(1);
    expect(clipPoses(set, state({ time: 10.61, actions: cast }))!.wc).toBe(0);
  });

  it('never jumps: a tenth of the time moves it a tenth as far', () => {
    const actions = [{ kind: 'attack' as const, time: 1 }, { kind: 'cast' as const, time: 2.5, ability: 'ember_ring' }];
    const most = (step: number) => {
      let last: number[][] | null = null;
      let far = 0;
      for (let i = 0; i * step < 4; i++) {
        const t = i * step;
        const now = drawn(state({ time: t, speed: Math.min(3, t), gone: t * t * 0.3, actions }));
        if (last) far = Math.max(far, furthest(now, last));
        last = now;
      }
      return far;
    };
    // A jump would be as far in the smaller step.
    expect(most(0.002)).toBeLessThan(0.15 * most(0.02));
  });

  it("brings a flier's body down, and leaves a death it has no clip for to the built one", () => {
    const low = Math.min(...drawn(state({ time: 9, dead: 1 })).map((p) => p[1]));
    expect(Math.abs(low)).toBeLessThan(0.01);
    const named = (end: 'stands' | 'lies') => ({ ...set, clips: { ...set.clips, death: { ...set.clips.death, end } } });
    expect(clipPoses(named('stands'), state({ time: 1.5, dead: 1 }))).not.toBeNull();
    expect(clipPoses(named('stands'), state({ time: 3, dead: 1 }))).toBeNull();
    expect(clipPoses(named('lies'), state({ time: 3, dead: 1 }))).not.toBeNull();
    const { death: _d, ...rest } = set.clips;
    expect(clipPoses({ ...set, clips: rest }, state({ time: 3, dead: 1 }))).toBeNull();
  });

  it('ducks, creeps, slides and hangs on a line with the clips for that, on the way between them over the way', () => {
    const c = (first: number, speed?: number) => ({ first, keys: 11, seconds: 1, ...(speed ? { speed } : {}) }) as unknown as PoseSet['clips'][string];
    const s: PoseSet = { ...set, clips: { idle: c(0), run: c(20, 6), crouch: c(40), crouchRun: c(60, 6), slide: c(80), zipline: c(100) } };
    const what = (more: Partial<ClipState>) => {
      const p = clipPoses(s, state(more))!;
      return [Math.floor(p.a / 20), Math.floor(p.b / 20), p.wb];
    };
    expect(what({ low: 1 })).toEqual([2, 3, 0]);
    expect(what({ low: 1, speed: 4 })).toEqual([2, 3, 1]);
    expect(what({ low: 1, speed: 8 })).toEqual([3, 4, 1]);
    // Half way down out of a run, into the creeping.
    expect(what({ low: 0.5, speed: 4 })).toEqual([1, 3, 0.5]);
    expect(what({ zip: 0.5, speed: 4 })).toEqual([1, 5, 0.5]);
    expect(what({ zip: 1, low: 1, speed: 9 })).toEqual([4, 5, 1]);
    // A set without them runs on.
    expect(clipPoses(set, state({ low: 1, speed: 3 }))).toEqual(clipPoses(set, state({ speed: 3 })));
  });

  it('goes from walk to run to sprint by its speed without a jump, and lies and crawls', () => {
    const c = (first: number, speed?: number) => ({ first, keys: 11, seconds: 1, ...(speed ? { speed } : {}) }) as unknown as PoseSet['clips'][string];
    const s: PoseSet = { ...set, clips: { idle: c(0), walk: c(20, 1.5), run: c(40, 2.3), sprint: c(60, 3.5), crouch: c(80), crouchRun: c(100, 1.5), prone: c(120), proneRun: c(140) } };
    /** How much of each clip shows, by its place. */
    const shown = (more: Partial<ClipState>) => {
      const p = clipPoses(s, state(more))!;
      const m = Array<number>(8).fill(0);
      m[Math.floor(p.a / 20)] += 1 - p.wb;
      m[Math.floor(p.b / 20)] += p.wb;
      return m;
    };
    for (const [speed, clip] of [[0, 0], [1.4, 1], [2.3, 2], [5, 3]]) expect(shown({ speed })[clip]).toBeCloseTo(1, 5);
    for (let v = 0; v < 5; v += 0.002) {
      const [p, q] = [shown({ speed: v }), shown({ speed: v + 0.002 })];
      expect(Math.max(...p.map((x, i) => Math.abs(x - q[i])))).toBeLessThan(0.05);
    }
    expect(shown({ low: 1, flat: 1 })[6]).toBe(1);
    expect(shown({ low: 1, flat: 1, speed: 0.8 })[7]).toBe(1);
    expect(shown({ low: 1, flat: 0.5 })).toEqual([0, 0, 0, 0, 0.5, 0, 0.5, 0]);
  });

  it('falls back: an ability with no clip of its own changes nothing, a model with no joints is none', () => {
    expect(clipPoses(set, state({ time: 5, actions: [{ kind: 'cast', time: 5, ability: 'lamp_oil' }] }))!.wc).toBe(0);
    expect(bakePoses(readSkeleton(model)!, [], facts)).toBeNull();
    // A build whose vertices are not the model's.
    const off = built.data.map((x, i) => (i % MESH_STRIDE === 1 ? x + 5 : x));
    expect(clipMesh(off, built.count, readSkeleton(model)!)).toBeNull();
  });

  // Heroes have up to 518 joints: two of a vertex go in one number, and 14 of 64 stood stiff past 255 (2026-12-31).
  it('moves the same with 600 more joints in its skin', () => {
    const skeleton = readSkeleton(lanternModel(600))!;
    const many = bakePoses(skeleton, readClips(file.slice().buffer as ArrayBuffer), facts)!;
    const bound = clipMesh(built.data, built.count, skeleton)!;
    expect(many.joints).toBe(600 + JOINTS.length);
    for (const s of [state(), state({ speed: 3, gone: 0.6, time: 7 }), state({ time: 10.1, actions: [{ kind: 'cast', time: 10, ability: 'ember_ring' }] })])
      expect(furthest(drawn(s, bound, many), drawn(s))).toBeLessThan(1e-6);
  });

  for (const lang of ['glsl', 'wgsl'] as const) for (const spare of [0, 600]) {
    it(`${lang}: draws what the CPU does${spare ? `, with ${spare} more joints` : ''}`, () => {
      const skeleton = readSkeleton(lanternModel(spare))!;
      const set = bakePoses(skeleton, readClips(file.slice().buffer as ArrayBuffer), facts)!;
      const mesh = clipMesh(built.data, built.count, skeleton)!;
      // The set further down the texture, as a second figure's is.
      const base = 3 * POSE_ROW;
      const moved = new Uint16Array(base * POSE_WORDS + set.data.length);
      moved.set(set.data, base * POSE_WORDS);
      const half = (h: number) => {
        const e = (h >> 10) & 31;
        return (h & 0x8000 ? -1 : 1) * (e ? 2 ** (e - 15) * (1 + (h & 1023) / 1024) : ((h & 1023) / 1024) * 2 ** -14);
      };
      const poseRow = ([joint]: number[], [row]: number[]) => {
        const [x, y] = poseTexel(joint);
        return Array.from({ length: 4 }, (_, i) => half(moved[(y * POSE_ROW * 3 + x + row) * 4 + i] ?? 0));
      };
      const states = [
        state({ time: 1.3 }), state({ time: 2.2, speed: 0.7, gone: 1.1 }), state({ time: 9.8, speed: 3, gone: 5.3, actions: [{ kind: 'cast', time: 10, ability: 'ember_ring' }] }),
        state({ time: 3.05, actions: [{ kind: 'attack', time: 3 }] }), state({ time: 1.4, dead: 1 }),
      ];
      const src = lang === 'glsl' ? figureGlslVs() : figureWgsl();
      let worst = 0;
      const out = [0, 0, 0];
      for (let v = 0; v < built.count; v += 7) {
        const o = v * MESH_STRIDE;
        const art = [12, 16].map((s) => Array.from(mesh.subarray(o + s, o + s + 4)));
        const call = shaderFunctions(src, lang, lang === 'glsl' ? { aArt0: art[0], aArt1: art[1] } : {}, { poseRow });
        for (const s of states) {
          const w = clipWords(base, clipPoses(set, s)!, 2);
          const both = [Array.from(mesh.subarray(o, o + 3)), Array.from(mesh.subarray(o + 7, o + 10))];
          const g = call('clipPose', both, w.up, w.yaw, w.pitch, ...(lang === 'wgsl' ? art : []));
          both.forEach((p, col) => {
            clipArticulate(mesh, o, p, w.up.map(Math.fround), Math.fround(w.yaw), w.pitch, col === 0, moved, out);
            worst = Math.max(worst, ...out.map((x, i) => Math.abs(x - g[3 * col + i])));
          });
        }
      }
      expect(worst).toBeLessThan(1e-3);
    });
  }

  it('names its joints as the clips do', () => {
    expect(set.joints).toBe(JOINTS.length);
    expect(Object.keys(set.clips).sort()).toEqual(['attack', 'cast:ember_ring', 'death', 'idle', 'run']);
  });
});
