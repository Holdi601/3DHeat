/**
 * A face's normal far from a map's middle. It is taken from how the position changes across a pixel; from the world
 * position itself that was rounding only, 850 km out (DCS Beslan, 2026-12-31: black dots over ground and walls).
 */
import { describe, expect, it } from 'vitest';
import { PLANT_WGSL_VS } from './plants';
import { BOX_VS, MESH_FS, MESH_VS, PLANT_VS, TERRAIN_VS } from './webgl2/shaders';
import { BOX_WGSL, MESH_NATIVE_WGSL, MESH_WGSL, TERRAIN_WGSL } from './webgpu/shaders';

const f = Math.fround;

/** The share of a level floor's pixels whose normal points up (within 10 degrees), in float32 as a graphics card works. */
function upright(near: boolean): number {
  const eye = [-166102.16, 664.7, 852263.3].map(f);
  const at = (px: number, py: number): number[] => {
    // A camera 2 m above the floor, looking along x: 800 lines, 90 degrees.
    const d = 2 / ((py + 0.5) / 400);
    const world = [eye[0]! + d, eye[1]! - 2, eye[2]! + (d * (px + 0.5)) / 400];
    return world.map((v, i) => (near ? f(f(v - eye[i]!)) : f(v)));
  };
  let ok = 0;
  let n = 0;
  for (let y = 40; y < 380; y += 7) {
    for (let x = 0; x < 380; x += 7) {
      const p = at(x, y);
      const a = at(x + 1, y).map((v, i) => f(v - p[i]!));
      const b = at(x, y + 1).map((v, i) => f(v - p[i]!));
      const c = [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
      n++;
      if (Math.abs(c[1]!) > Math.cos(Math.PI / 18) * Math.hypot(...c) && Math.hypot(...c) > 1e-9) ok++;
    }
  }
  return ok / n;
}

describe('face normals far from a map\'s middle', () => {
  it('are noise from the world position and whole from the position seen from the camera', () => {
    expect(upright(false)).toBeLessThan(0.7);
    expect(upright(true)).toBe(1);
  });

  it('every mesh shader takes them from the position seen from the camera', () => {
    for (const s of [MESH_WGSL, MESH_NATIVE_WGSL]) {
      expect(s).toContain('let dp1 = dpdx(in.near);');
      expect(s).not.toMatch(/dpd[xy]\(in\.world\)/);
    }
    expect(MESH_FS).toContain('vec3 dp1 = dFdx(vNear);');
    expect(MESH_FS).not.toMatch(/dFd[xy]\(vWorld\)/);
    // Each vertex stage takes the camera off before it adds the shape's own corner.
    for (const s of [MESH_WGSL, PLANT_WGSL_VS, BOX_WGSL, TERRAIN_WGSL]) expect(s).toMatch(/out\.near = /);
    for (const s of [MESH_VS, PLANT_VS, BOX_VS, TERRAIN_VS]) expect(s).toMatch(/vNear = /);
  });
});
