import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { structuresOcclude } from './level';

/**
 * Hidden walls hide no heat (user test 2026-12-12, H3). The rule, and that every renderer's depth seal, structure
 * depth and peeled layers go through it rather than taking every structure.
 */
describe('structures occlude only where they are drawn', () => {
  const level = (faces: boolean, tiles: boolean) => ({ structure: { showFaces: faces }, tiles: { faces: tiles } });

  it('follows the faces switch for the level and the tiles switch for world tiles', () => {
    expect(structuresOcclude(level(true, false), false)).toBe(true);
    expect(structuresOcclude(level(false, true), false)).toBe(false);
    expect(structuresOcclude(level(false, true), true)).toBe(true);
    expect(structuresOcclude(level(true, false), true)).toBe(false);
  });

  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

  it('WebGPU: the seal, the structure depth and the peel take the drawn structures only', () => {
    const src = read('./webgpu/renderer.ts');
    for (const fn of ['private sealStructures(', 'private renderStructureDepth(', 'private peelDepthLayers(', 'private activeLayers(']) {
      const at = src.indexOf(fn);
      expect(at, fn).toBeGreaterThan(0);
      expect(src.slice(at, at + 1600), fn).toContain('this.occluders(');
    }
  });

  it('WebGL2: the seal, the structure depth and the peel take the drawn structures only, and stale layers are not read', () => {
    const src = read('./webgl2/renderer.ts');
    for (const fn of ['private sealStructureDepth(', 'private renderStructureDepth(', 'private peelDepthLayers(']) {
      const at = src.indexOf(fn);
      expect(at, fn).toBeGreaterThan(0);
      expect(src.slice(at, at + 1200), fn).toContain('this.occluders(');
    }
    expect(src).toContain('occlusion > 0 ? this.peeledLayers : 0');
  });

  it('native: the seal, the structure depth and the peel ask `occludes`', () => {
    const src = read('../../native/crates/viewport/src/renderer.rs');
    expect(src).toContain('fn occludes(p: &Packet, tile: bool) -> bool');
    for (const fn of ['fn structure_depth(', 'fn peel_layers(', 'fn peel_count(']) {
      const at = src.indexOf(fn);
      expect(at, fn).toBeGreaterThan(0);
      expect(src.slice(at, at + 4000), fn).toContain('occludes(p,');
    }
    expect(src).toContain('self.meshes().filter(|m| occludes(p, m.tile))');
  });
});
