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

  it('shows no stand-in box while the model is on its way, then fades the model in (Ready or Not boxes, 2026-12-31)', async () => {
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
    // While its model is on its way: nothing drawn of it, never the stand-in.
    for (let i = 0; i < 50; i++) expect(frame().filter((x) => x.alpha > 0)).toEqual([]);

    await loadPackFigures([name]);
    const seen: number[] = [];
    for (let i = 0; i <= 40; i++, now += 10) {
      // In frames whose own work left no time to build anything, as while a recording plays.
      sliceBudget.ms = 2;
      sliceFrame(now - 20);
      const all = frame().filter((x) => x.alpha > 0);
      // Only ever the model: one mesh at most.
      expect(new Set(all.map((x) => x.mesh)).size).toBeLessThanOrEqual(1);
      seen.push(all[0]?.alpha ?? 0);
    }
    // It fades in, no step between frames larger than the time between them explains, and ends whole.
    expect(seen.some((a) => a > 0.2 && a < 0.8)).toBe(true);
    for (let i = 1; i < seen.length; i++) expect(Math.abs(seen[i] - seen[i - 1])).toBeLessThan(0.1);
    expect(seen[seen.length - 1]).toBeCloseTo(1, 5);
  });

  it('shows the stand-in after five seconds where the model takes its time, then the model over it', async () => {
    const name = 'tiger-i-e';
    let come: (r: Response) => void = () => undefined;
    vi.stubGlobal('fetch', () => new Promise<Response>((ok) => (come = ok)));
    installFigurePackIndex(CATALOG, { version: 1, figures: { [name]: 'a3' }, units: {} }, FIGURES, ALIASES);
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const f = new FigureReplay();
    const d = oneTank(name);
    const frame = () => {
      f.build(d, new Float32Array(CUBE_STRIDE), 1, new Int32Array(1), { scale: 1, unknown: 'box', time: 5 });
      return drawn(f).filter((x) => x.alpha > 0);
    };
    for (now = 1000; now < 5900; now += 100) expect(frame()).toEqual([]);
    now = 6100;
    const standIn = frame();
    expect(standIn.some((x) => x.alpha > 0.99)).toBe(true);
    for (let i = 0; i < 20; i++) await Promise.resolve(); // its fetch waits its turn
    come(new Response(encodePackFigure(boxFigure()).slice().buffer, { status: 200 }));
    await loadPackFigures([name]);
    // The unit is there in every frame of the change.
    for (let i = 0; i <= 40; i++, now += 10) expect(Math.max(...frame().map((x) => x.alpha))).toBeGreaterThan(0.9);
    now += 5000;
    expect(frame().map((x) => x.mesh)).not.toEqual(standIn.map((x) => x.mesh));
  });

  it('shows the stand-in where the model cannot be had, not nothing', async () => {
    const name = 'tiger-i-e';
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
    installFigurePackIndex(CATALOG, { version: 1, figures: { [name]: 'a2' }, units: {} }, FIGURES, ALIASES);
    await loadPackFigures([name]);
    const f = new FigureReplay();
    const d = oneTank(name);
    const build = () => f.build(d, new Float32Array(CUBE_STRIDE), 1, new Int32Array(1), { scale: 1, unknown: 'box', time: 5 });
    build();
    // Drawn, it was asked for once more.
    await loadPackFigures([name]);
    build();
    expect(drawn(f).some((x) => x.alpha > 0.99)).toBe(true);
  });
});
