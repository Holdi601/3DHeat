import { describe, expect, it } from 'vitest';
import { chooseWorldGrid } from '../worldHeat';
import { atlasLayout, MAX_ROW_LAYERS, rowLayers, worldLineVs, worldPointVs } from './worldHeat';

const bounds = { minX: 0, maxX: 4000, minY: 0, maxY: 300, minZ: 0, maxZ: 3000 };

describe('WebGL2 world heat', () => {
  it('derives its splat shaders from the point and line heat shaders', () => {
    const point = worldPointVs();
    const line = worldLineVs();
    for (const s of [point, line]) {
      expect(s).toContain('int sprite = vid / uWVerts;');
      expect(s).toContain('worldEmit(');
      // The screen tail is gone: nothing is projected through the camera.
      expect(s).not.toContain('vOccludeAt = occlusionThreshold');
    }
    expect(line).toContain('w * fadeA, w * fadeB, lineFlags');
  });

  it('packs any grid within its limits into the atlas', () => {
    const max = 16384;
    const maxCells = (max * max) / 4;
    for (const [nx, ny, nz] of [
      [max / 2, 4, max / 8],
      [max / 2 + 1, 2, max / 2 - 1],
      [97, 1000, 300],
      [8192, 1, 8192],
      [3000, 49, 2000],
    ]) {
      if (nx * ny * nz > maxCells) continue;
      const lay = atlasLayout({ nx, ny, nz }, max);
      expect(lay, `${nx}x${ny}x${nz}`).not.toBeNull();
      expect(lay!.w).toBeLessThanOrEqual(max);
      expect(lay!.h).toBeLessThanOrEqual(max);
      expect(lay!.tx * Math.ceil(ny / lay!.tx)).toBeGreaterThanOrEqual(ny);
    }
    expect(atlasLayout({ nx: max + 1, ny: 1, nz: 1 }, max)).toBeNull();
  });

  it('covers every layer within a radius of a row, and one when projected down', () => {
    const radius = 30;
    const cloud = chooseWorldGrid({ bounds, radius, kind: 'volume', projectDown: false, maxCells: 4e6, max3D: 8192 });
    const thick = cloud.yEdges[1] - cloud.yEdges[0];
    expect(rowLayers(cloud, 2 * radius)).toBeGreaterThanOrEqual(Math.ceil((2 * radius) / thick) + 1);
    const heights = new Float32Array(5000).map((_, i) => (i % 5 === 0 ? 2000 + (i % 37) * 20 : (i % 3) * 0.5));
    const paint = chooseWorldGrid({ bounds: { ...bounds, maxY: 3000 }, radius, kind: 'surface', projectDown: false, maxCells: 4e6, max3D: 8192, heights });
    expect(paint.uniformY).toBe(false);
    const n = rowLayers(paint, 2 * radius);
    // Brute force: the layers a 2r span starting anywhere meets.
    let most = 1;
    const e = paint.yEdges;
    for (let y = e[0]; y < e[paint.ny]; y += 0.25) {
      const hit = Array.from({ length: paint.ny }, (_, j) => j).filter((j) => e[j + 1] > y && e[j] < y + 2 * radius);
      most = Math.max(most, hit.length);
    }
    expect(n).toBe(Math.min(MAX_ROW_LAYERS, most));
    const down = chooseWorldGrid({ bounds, radius, kind: 'surface', projectDown: true, maxCells: 4e6, max3D: 8192 });
    expect(rowLayers(down, 2 * radius)).toBe(1);
  });
});
