/**
 * Lines never cross a person, and look lines fade out near the camera (2026-12-22): seen from close by, a person
 * facing the camera sent the edges of their view cone toward it and across the picture, through faces.
 *
 * - Every renderer draws the frame's lines (trails, view cones, look lines, hole outlines) before the figures and
 *   without writing depth, so a figure drawn after stands over every line, also one in front of it (its own cone).
 * - A look line's alpha carries its fade (`lineFade.ts`): none nearer than 2 m to the camera, full from 6 m.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { lineAlpha, lineBase, NEAR_FADE_M, nearFaded } from './lineFade';
import { shaderFunctions } from './shaderRun';
import { LINE_WGSL } from './webgpu/shaders';
import { LINE_FS } from './webgl2/shaders';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

describe('look lines near the camera', () => {
  it('fade from full at 6 m to nothing at 2 m, in the world\'s own units', () => {
    expect(NEAR_FADE_M).toEqual([2, 6]);
    for (const k of [1, 100 / 2.54, 0.5]) {
      const e = nearFaded(0.5, k);
      expect(e).toBeLessThan(0);
      expect(lineBase(e)).toBeCloseTo(0.5, 6);
      const m = Math.max(1, Math.round(k * 8)) / 8;
      expect(lineAlpha(e, 1 * m)).toBe(0);
      expect(lineAlpha(e, 2 * m)).toBe(0);
      expect(lineAlpha(e, 4 * m)).toBeCloseTo(0.25, 6);
      expect(lineAlpha(e, 6 * m)).toBeCloseTo(0.5, 6);
      expect(lineAlpha(e, 50 * m)).toBeCloseTo(0.5, 6);
    }
    // A plain alpha is a plain alpha, near or far.
    expect(lineAlpha(0.7, 0.1)).toBe(0.7);
    expect(lineBase(0.7)).toBe(0.7);
    expect(lineBase(nearFaded(0, 1))).toBe(0);
    expect(lineBase(nearFaded(1, 1))).toBeCloseTo(1, 6);
  });
  for (const [lang, src] of [['glsl', LINE_FS], ['wgsl', LINE_WGSL]] as const) {
    it(`${lang}: the line shader fades them as the CPU does`, () => {
      const call = shaderFunctions(src, lang);
      for (const enc of [0.8, nearFaded(0.5, 1), nearFaded(0.95, 39.37), nearFaded(0.3, 0.25)])
        for (const d of [0, 1, 2.5, 4, 5.9, 8, 300]) {
          expect(call('lineAlpha', enc, d)[0]).toBeCloseTo(lineAlpha(enc, d), 4);
          expect(call('lineBase', enc)[0]).toBeCloseTo(lineBase(enc), 4);
        }
      // The see-through check and the colour take the alpha without its mark.
      expect(src).toMatch(lang === 'glsl' ? /lineBase\(vColor\.a\) >= / : /lineBase\(in\.colour\.a\) >= /);
    });
  }
});

describe('no line over a figure', () => {
  it('WebGPU: the lines before the figures, writing no depth', () => {
    const s = read('./webgpu/renderer.ts');
    const lines = s.indexOf("pass.setBindGroup(0, this.sceneBindGroup(this.linePipeline, 'line', dataOffset));");
    const figures = s.indexOf('this.figures.draw(pass, params.figureBatches');
    const tracks = s.indexOf('this.tracks.draw(pass, this.figures, group)');
    expect(lines).toBeGreaterThan(0);
    expect(lines).toBeLessThan(figures);
    expect(lines).toBeLessThan(tracks);
    expect(s).toContain('depthWriteEnabled: depthWrite && tris && alphaPass !== 2');
  });
  it('WebGL2: the lines before the figures, writing no depth', () => {
    const s = read('./webgl2/renderer.ts');
    const lines = s.indexOf("this.drawDynamicLines(params, params.trailVerts, params.trailVertCount, this.trailVao, this.trailBuf, 'trail')");
    expect(lines).toBeGreaterThan(0);
    expect(lines).toBeLessThan(s.indexOf('this.figures.draw(params.figureBatches, params.viewProjRel, this.relCamera, null, 1)'));
    expect(lines).toBeLessThan(s.indexOf('this.tracks.draw(params.gpuTracks'));
    expect(s).toMatch(/gl\.depthMask\(false\);\s*gl\.drawArrays\(gl\.LINES, 0, vertCount\);/);
  });
  it('the app: the lines before the figures, writing no depth', () => {
    const s = read('../../native/crates/viewport/src/renderer.rs');
    const lines = s.indexOf('self.figures.draw_trails(&mut pass, &figs, data);');
    expect(lines).toBeGreaterThan(0);
    expect(lines).toBeLessThan(s.indexOf('self.figures.draw(&mut pass, &figs, rel, false);'));
    expect(lines).toBeLessThan(s.indexOf('self.tracks.draw(&mut pass, &self.figures, plain, false);'));
    const f = read('../../native/crates/viewport/src/figures.rs');
    // The trail pipeline: lines (not triangles), so `tris` is false and no depth is written.
    expect(f).toContain('let trail = line(ll, false, 0.0, sf, true);');
    expect(f).toContain('depth_write_enabled: Some(tris && alpha_pass > 0.5 && alpha_pass < 1.5)');
  });
});
