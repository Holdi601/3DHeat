import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { structuresColoured } from './level';
import { markTint, texturedBase, tintsTexture, TINT_MARK, TINT_MARK_SRC, TINT_SPLIT, TINT_SPLIT_SRC, unmarked } from './levelTint';
import { MESH_FS } from './webgl2/shaders';
import { MESH_NATIVE_WGSL, MESH_WGSL } from './webgpu/shaders';

/**
 * A texture tinted by its vertex colour (`extras.tintByVertexColor`): Source 2 paints one texture many ways, and
 * baked into the texture each shade was an image of its own (a Deadlock map went from 445 images to 1,840).
 */
describe('textures tinted by the vertex colour', () => {
  it('reads the flag only when it is true', () => {
    expect(tintsTexture({ extras: { tintByVertexColor: true } })).toBe(true);
    for (const m of [undefined, {}, { extras: {} }, { extras: { tintByVertexColor: 1 } }, { extras: { tintByVertexColor: false } }]) {
      expect(tintsTexture(m)).toBe(false);
    }
  });

  it('marks a colour so that it is told from any untinted one and comes back as it was', () => {
    const c = markTint(new Float32Array([0, 0.5, 1, 1.2, -0.1, 0.25]));
    expect(Array.from(c).every((v) => v >= TINT_SPLIT)).toBe(true);
    expect(Array.from(c).map(unmarked)).toEqual([0, 0.5, 1, 1, 0, 0.25]);
    // An untinted colour (always 0..1) is itself.
    for (const v of [0, 0.3, 1]) expect(unmarked(v)).toBe(v);
    // The split lies between the brightest colour (1) and the darkest tint (the mark itself).
    expect(1).toBeLessThan(TINT_SPLIT);
    expect(TINT_SPLIT).toBeLessThan(TINT_MARK);
  });

  it('multiplies the texel by a tint, and leaves it alone for a fallback colour', () => {
    const texel: [number, number, number] = [0.8, 0.6, 0.4];
    expect(texturedBase(texel, [0.5, 0.25, 1].map((c) => c + TINT_MARK) as [number, number, number])).toEqual([0.4, 0.15, 0.4]);
    // A level without the flag: the colour is the texture's fallback and the texel is drawn as it is.
    expect(texturedBase(texel, [0.5, 0.25, 1])).toEqual(texel);
    expect(texturedBase(texel, [1, 1, 1])).toEqual(texel);
  });

  it('is the same in the WebGL2, WebGPU and native level shaders', () => {
    const glsl = [
      `bool tinted = vColour.r >= ${TINT_SPLIT_SRC};`,
      `vec3 colour = tinted ? clamp(vColour - vec3(${TINT_MARK_SRC}), 0.0, 1.0) : vColour;`,
      'vec3 base = mix(vec3(1.0), colour, uVertexColour);',
      'base = tinted ? texel * colour : texel;',
    ];
    for (const line of glsl) expect(MESH_FS.split(line).length - 1).toBe(1);
    expect(MESH_FS).not.toContain('base = texel;');
    const wgsl = [
      `let tinted = in.colour.r >= ${TINT_SPLIT_SRC};`,
      `let colour = select(in.colour, clamp(in.colour - vec3<f32>(${TINT_MARK_SRC}), vec3<f32>(0.0), vec3<f32>(1.0)), tinted);`,
      'var base = mix(vec3<f32>(1.0), colour, u.cullCfg.z);',
      'base = texel * select(vec3<f32>(1.0), colour, tinted);',
    ];
    // The page's WebGPU shader, the native viewport's as the engine makes it, and as it is written out for the
    // viewport's crate (shaderExport.ts; its test fails when that file is stale).
    const exported = readFileSync(new URL('../../native/crates/viewport/wgsl/mesh.wgsl', import.meta.url), 'utf8');
    for (const src of [MESH_WGSL, MESH_NATIVE_WGSL, exported]) {
      for (const line of wgsl) expect(src.split(line).length - 1).toBe(1);
      expect(src).not.toContain('base = texel;');
    }
  });

  it('counts a tinted structure as coloured by the colour it stands for', () => {
    const white = markTint(new Float32Array([1, 1, 1, 1, 1, 1]));
    expect(structuresColoured(new Uint32Array([0, 1]), white)).toBe(false);
    const red = markTint(new Float32Array([0.9, 0.2, 0.1, 0.9, 0.2, 0.1]));
    expect(structuresColoured(new Uint32Array([0, 1]), red)).toBe(true);
  });
});
