import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Dataset } from '../state/types';
import { sliceBudget, sliceFrame } from '../data/slices';
import { CUBE_STRIDE } from '../data/tracks';
import { ALIASES, CATALOG, FIGURES } from './catalog';
import { installFigurePackIndex, loadPackFigures, removeFigurePack } from './figurepack';
import { encodePackFigure } from './figurepackBin';
import type { MeshFigureData } from './meshfig';
import { FigureReplay } from './replay';

/** A one-box hull, as a model pack's figure. */
function boxFigure(): MeshFigureData {
  const p = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1].map((v) => v * 65535);
  const t = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];
  const b64 = Buffer.from(new Uint16Array([1, 8, 12, ...p, ...t]).buffer).toString('base64');
  return { anchor: 'ground', box: [-2, 0, -1, 2, 2, 1], parts: [{ name: 'hull', pivot: [0, 0, 0] }], lods: [b64, b64, b64] };
}

function oneTank(vehicle: string): Dataset {
  return {
    id: 'swap',
    name: 'swap',
    count: 2,
    px: new Float32Array(2),
    py: new Float32Array(2),
    pz: new Float32Array(2),
    time: Float64Array.from([0, 100]),
    personId: new Uint32Array(2),
    personLabels: ['a'],
    personTeam: new Uint16Array(1),
    sessionId: null,
    lifetime: null,
    yaw: new Float32Array(2),
    pitch: new Float32Array(2),
    metresPerUnit: 1,
    bounds: { minX: -10, minY: -1, minZ: -10, maxX: 10, maxY: 1, maxZ: 10 },
    timeRange: [0, 100],
    attrs: [{ name: 'vehicle', kind: 'category', data: new Uint32Array(2), min: 0, max: 0, categories: [vehicle] }],
  } as unknown as Dataset;
}

/** Where an instance holds its strength (`InstanceBatches.add`). */
const ALPHA = 7;

/** Each mesh drawn by the last build with how strongly, in the order drawn. */
function drawn(f: FigureReplay): { mesh: unknown; alpha: number }[] {
  return f.batches.list.filter((b) => b.count > 0).map((b) => ({ mesh: b.mesh, alpha: Math.abs(b.data[ALPHA]) }));
}

describe("a model taking its stand-in's place", () => {
  afterEach(() => {
    removeFigurePack(CATALOG, FIGURES);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    sliceBudget.ms = Infinity;
  });

  it('fades in over the stand-in, with no frame of a box and nothing showing through', async () => {
    const name = 'tiger-i-e';
    vi.stubGlobal('fetch', async () => new Response(encodePackFigure(boxFigure()).slice().buffer, { status: 200 }));
    installFigurePackIndex(CATALOG, { version: 1, figures: { [name]: 'a1' }, units: {} }, FIGURES, ALIASES);
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);

    const d = oneTank(name);
    const f = new FigureReplay();
    const cubes = new Float32Array(CUBE_STRIDE);
    const rows = new Int32Array(1);
    const frame = () => {
      f.build(d, cubes, 1, rows, { scale: 1, unknown: 'box', time: 5 });
      return drawn(f);
    };
    let first = frame();
    for (let i = 0; i < 50 && !first.length; i++) first = frame();
    expect(first.length).toBe(1);
    const standIn = first[0].mesh;

    await loadPackFigures([name]);
    const seen: { model: number; standIn: number }[] = [];
    for (let i = 0; i <= 40; i++, now += 10) {
      // In frames whose own work left no time to build anything, as while a recording plays.
      sliceBudget.ms = 2;
      sliceFrame(now - 20);
      const all = frame();
      seen.push({ model: all.find((x) => x.mesh !== standIn)?.alpha ?? 0, standIn: all.find((x) => x.mesh === standIn)?.alpha ?? 0 });
    }
    // Never a frame without the unit's figure, one of the two always whole.
    for (const s of seen) expect(Math.max(s.model, s.standIn)).toBeCloseTo(1, 5);
    // Both in the middle, no step between frames larger than the time between them explains.
    expect(seen.some((s) => s.model > 0.2 && s.model < 0.8 && s.standIn === 1)).toBe(true);
    expect(seen.some((s) => s.standIn > 0.2 && s.standIn < 0.8 && s.model === 1)).toBe(true);
    for (let i = 1; i < seen.length; i++) {
      expect(Math.abs(seen[i].model - seen[i - 1].model)).toBeLessThan(0.1);
      expect(Math.abs(seen[i].standIn - seen[i - 1].standIn)).toBeLessThan(0.1);
    }
    expect(seen[seen.length - 1]).toEqual({ model: 1, standIn: 0 });
  });
});
