import { describe, expect, it } from 'vitest';
import { STRUCTURE_LIGHT_EXPONENT, structureShade } from './levelLight';
import { MESH_FS } from './webgl2/shaders';
import { MESH_NATIVE_WGSL, MESH_WGSL } from './webgpu/shaders';

/**
 * Textured structures are lit in linear light. A game rock (albedo 0.27 in sRGB) in shade - the shaders' ambient
 * 0.26 - came out at 0.07 (18 of 255) and read as a black blob next to the ground; a sunlit face (0.73) keeps
 * nearly its whole light.
 */
describe('textured structure light', () => {
  it('keeps a dark texture in shade visibly above black', () => {
    const rock = 0.27;
    expect(rock * 0.26).toBeLessThan(0.08); // the old light
    expect(rock * structureShade(0.26, 1)).toBeGreaterThan(0.14);
    expect(structureShade(0.73, 1)).toBeGreaterThan(0.85);
    expect(structureShade(0.95, 1)).toBeLessThanOrEqual(1);
    // brightness scales it as before; never negative
    expect(structureShade(0.5, 2)).toBeCloseTo(2 * structureShade(0.25, 1), 6);
    expect(structureShade(-1, 1)).toBe(0);
  });

  it('is the same formula in the WebGL2, WebGPU and native level shaders, for structures only', () => {
    const glsl = `lum = bright * pow(max(lum / bright, 0.0), ${STRUCTURE_LIGHT_EXPONENT});`;
    const wgsl = `shadeOut = bright * pow(max(lum / bright, 0.0), ${STRUCTURE_LIGHT_EXPONENT});`;
    expect(MESH_FS.split(glsl).length - 1).toBe(1);
    for (const src of [MESH_WGSL, MESH_NATIVE_WGSL]) expect(src.split(wgsl).length - 1).toBe(1);
    // the ground's softened light is untouched, and comes first (texture mode 1)
    expect(MESH_FS.indexOf('mix(1.0, shaded / 0.8, 0.45)')).toBeLessThan(MESH_FS.indexOf(glsl));
    expect(MESH_WGSL.indexOf('mix(1.0, (lum / bright) / 0.8, 0.45)')).toBeLessThan(MESH_WGSL.indexOf(wgsl));
  });
});
