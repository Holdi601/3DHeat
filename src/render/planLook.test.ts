import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { cutDrawFor, insideCut, lanes } from '../cut/draw';
import { heightsOf, overPlan, planOf } from './openRoofs';
import { PLAN_FROM, PLAN_GLSL, PLAN_WALL_DEPTH_M, planLanes, planWgsl } from './planLook';
import { MESH_WGSL } from './webgpu/shaders';
import { MESH_FS } from './webgl2/shaders';
import { RIMS_ABOVE_M, RIMS_NEAR_M, RimsNear } from './rimsNear';
import { shaderFunctions } from './shaderRun';

/** A building of 40 by 20, and a few people who began far outside it. */
const match = (scale = 1) => {
  const n = 1000;
  const at = (f: (i: number) => number) => Float32Array.from({ length: n }, (_, i) => f(i) * scale);
  return { count: n, px: at((i) => (i % 50 === 0 ? 200 : i % 40)), py: at((i) => (i % 2 ? 4 : 0)), pz: at((i) => (i % 50 === 0 ? -150 : i % 20)) } as unknown as Dataset;
};

describe('the open level as a plan', () => {
  it('knows the building from the spawns outside it', () => {
    const h = heightsOf(match())!;
    expect(h.at.maxX).toBeLessThan(41);
    expect(h.at.minZ).toBeGreaterThan(-1);
  });

  it('cuts nothing else than the open roof does, and is told apart from every cut of the viewer', () => {
    const roof = lanes({ maxY: 6 });
    for (const scale of [1, 39.37]) {
      const c = planOf(roof, match(scale), scale);
      expect(c[7]).toBeLessThan(-PLAN_FROM);
      expect(-c[7] - PLAN_FROM).toBeCloseTo(scale, 4);
      expect(insideCut(c, 1e4, 5.9, -1e4)).toBe(true);
      expect(insideCut(c, 0, 6.1, 0)).toBe(false);
      expect(roof[7]).toBe(0); // its own copy
    }
    const own = { enabled: true, axis: 'y', center: 0, thickness: 2, outsideOpacity: 0, clipHeat: true, mapTop: 1, side: { x: 1, z: 0, from: 0, deep: 3 } } as never;
    expect(cutDrawFor(own, null)!.level![7]).toBeGreaterThan(-(PLAN_FROM - 0.5));
  });

  it('is for an eye over the building, and stays while the eye bobs at the edge', () => {
    expect(overPlan(false, 30, 6, 1)).toBe(true);
    expect(overPlan(false, 7, 6, 1)).toBe(false);
    expect(overPlan(true, 7, 6, 1)).toBe(true);
    expect(overPlan(true, 6.5, 6, 1)).toBe(false);
    expect(overPlan(true, 30, null, 1)).toBe(false);
  });

  it('both renderers shade it alike, and no line of a cut is drawn over it', () => {
    const numbers = (s: string) => (s.match(/\d+\.\d+/g) ?? []).join(' ');
    expect(numbers(PLAN_GLSL)).toBe(numbers(planWgsl('uCutHi', 'uCutSlab')));
    expect(MESH_WGSL).toContain('if ((u.cutHi.w > -0.5 && u.cutHi.w < 1.5) || planned()) { return 0.0; }');
    expect(planLanes(lanes({}), { minX: 1, minZ: 2, maxX: 3, maxZ: 4 }, 1).slice(8)).toEqual(Float32Array.of(1, 2, 3, 4));
  });

  it('the inside of a wall is dark whichever way it is cut, in both renderers, and never a textured sheet', () => {
    for (const [s, eye, here] of [[MESH_WGSL, 'cutAway(u.camera.xyz)', '!cutAway(in.world)'], [MESH_FS, 'cutAway(uCameraPos)', '!cutAway(vWorld)']]) {
      const line = s.split('\n').find((l) => l.includes('if (behind'))!;
      for (const part of ['textured)', eye, here]) expect(line).toContain(part);
      // After the plan's own shading, before the line of the cut.
      expect(s.indexOf('planned()) {')).toBeLessThan(s.indexOf(line));
    }
    // Asked with the lanes the viewer cuts with: an eye out of what stays, by height, from the side, round a box.
    const band = { enabled: true, axis: 'y', center: 1.5, thickness: 3, outsideOpacity: 0, clipHeat: true, mapTop: 2.5 };
    expect(insideCut(cutDrawFor(band as never, null)!.level, 0, 30, 0)).toBe(false);
    expect(insideCut(cutDrawFor({ ...band, enabled: false, side: { x: 1, z: 0, from: 0, deep: null } } as never, null)!.level, -9, 1, 0)).toBe(false);
    expect(insideCut(cutDrawFor({ ...band, enabled: false, box: { minX: 0, maxX: 5, minZ: 0, maxZ: 5 } } as never, null)!.level, 20, 1, 2)).toBe(false);
  });

  it('is black on the inside of a wall in the building only, where it is cut: elsewhere a sheet seen from behind is shaded as its front (was: black leaf cards and roofs in and beside the plan)', () => {
    // A cut at 10 m, one unit a metre, the building from (0, 0) to (40, 20).
    const hi = [0, 10, 0, -(PLAN_FROM + 1)], slab = [0, 0, 40, 20];
    for (const [lang, src, g] of [['wgsl', planWgsl('u.cutHi', 'u.cutSlab'), { 'u.cutHi': hi, 'u.cutSlab': slab }], ['glsl', PLAN_GLSL, { uCutHi: hi, uCutSlab: slab }]] as const) {
      const shade = (p: number[], back: boolean, n = [1, 0, 0]) => shaderFunctions(src, lang, g)('planShade', p, n, back)[0];
      // In the building, a wall's inside where it is cut: black.
      expect(shade([10, 9.5, 10], true)).toBeLessThan(0.06);
      // There, a leaf card lying flat seen from below: no wall, shaded as its front.
      expect(shade([10, 9.5, 10], true, [0, 1, 0])).toBeCloseTo(shade([10, 9.5, 10], false, [0, 1, 0]), 5);
      // Beside it, the same face from behind is the face from in front.
      expect(shade([60, 9, 10], true)).toBeCloseTo(shade([60, 9, 10], false), 5);
      expect(shade([60, 9, 10], true)).toBeGreaterThan(0.1);
      // A standing face at the cut's height: dark as a cut wall in the building, a tree's leaves beside it no darker than its foot.
      expect(shade([10, 9.8, 10], false)).toBeLessThan(0.15);
      expect(shade([43, 9.8, 10], false)).toBeGreaterThan(0.3);
      expect(shade([43, 9.8, 10], false)).toBeGreaterThanOrEqual(shade([43, 7, 10], false) - 1e-6);
      // In the building's box but down on the storey's floor, under the band a cut wall shows: a planter's leaves, as their front.
      expect(shade([10, 10 - PLAN_WALL_DEPTH_M - 1, 10], true)).toBeCloseTo(shade([10, 10 - PLAN_WALL_DEPTH_M - 1, 10], false), 5);
    }
  });

  it('outlines the holes from further off than in a room', () => {
    const lines = { data: Float32Array.from([50, 0, 0, 1, 1, 0, 1, 51, 0, 0, 1, 1, 0, 1]), count: 2 };
    const near = new RimsNear();
    expect(near.after(null, 0, lines, [0, 0, 0], 1, RIMS_NEAR_M)!.count).toBe(0);
    expect(near.after(null, 0, lines, [0, 0, 0], 1, RIMS_ABOVE_M)!.count).toBe(2);
    expect(near.after(null, 0, lines, [0, 0, 0], 1)!.count).toBe(0);
  });
});
