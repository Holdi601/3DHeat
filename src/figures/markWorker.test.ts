import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FireBody } from '../data/fires';
import type { Dataset } from '../state/types';
import type { HitMarks } from './hitmarks';
import type { Joint, Template } from './kit';

/**
 * Hit marks put onto a figure by the worker (`markWorker.ts`), as the browser and the app do it: the same as put on
 * where there is no worker (every other test). The worker here is its own module, answering in this thread.
 */

type Listener = (e: { data: unknown }) => void;

/** The worker's side: its `self`, whose answers go to the one who asked. */
const inside: { onmessage?: (e: { data: unknown }) => unknown; postMessage: (data: unknown) => void } = { postMessage: (data) => listeners.forEach((l) => l({ data })) };
const listeners: Listener[] = [];

class HereWorker {
  addEventListener(_: string, l: Listener): void {
    listeners.push(l);
  }
  postMessage(data: unknown): void {
    void Promise.resolve().then(() => inside.onmessage!({ data }));
  }
}

/** A hull and two turrets, the after one resting aft, each a square block; the guns named as World of Warships' packs do. */
function ship(): Template {
  const joints: Joint[] = [
    { kind: 'yaw', pivot: [10, 2, 0], parent: -1, rest: 0, mount: { n: 1, weapon: 'main_gun', gunId: 0 } },
    { kind: 'yaw', pivot: [-10, 2, 0], parent: -1, rest: Math.PI, mount: { n: 2, weapon: 'main_gun', gunId: 1 } },
  ];
  const v: number[] = [];
  const j: number[] = [];
  /** A block's four sides, two triangles each. */
  const block = (joint: number, x: number, y0: number, y1: number, half: number, wide: number) => {
    const c = [
      [x - half, -wide],
      [x + half, -wide],
      [x + half, wide],
      [x - half, wide],
    ];
    for (let i = 0; i < 4; i++) {
      const [a, b] = [c[i], c[(i + 1) % 4]];
      for (const [p, y] of [[a, y0], [b, y0], [b, y1], [a, y0], [b, y1], [a, y1]] as [number[], number][]) {
        v.push(p[0], y, p[1], 0.5, 0.5, 0.5, 1);
        j.push(joint);
      }
    }
  };
  block(0, 0, 0, 2, 20, 3);
  block(1, 10, 2, 4, 2, 2);
  block(2, -10, 2, 4, 2, 2);
  const fixed = Float32Array.from(v);
  return {
    team: new Float32Array(0),
    fixed,
    fixedN: new Float32Array((fixed.length / 7) * 4),
    teamN: new Float32Array(0),
    min: [-20, 0, -3],
    max: [20, 4, 3],
    anchor: 'ground',
    triangles: fixed.length / 21,
    joints,
    fixedJ: Uint8Array.from(j),
    teamJ: new Uint8Array(0),
  } as Template;
}

/** The forward turret turned a quarter to the right from second 2 on. */
function battle(): Dataset {
  const list = [
    { t: 0, yaw: 0 },
    { t: 2, yaw: Math.PI / 2 },
    { t: 4, yaw: Math.PI / 2 },
  ];
  const n = list.length;
  const word = (name: string, value: string) => ({ name, kind: 'category', data: new Uint32Array(n), min: 0, max: 0, categories: [value] });
  const num = (name: string, data: number[]) => ({ name, kind: 'number', data: Float32Array.from(data), min: -4, max: 4 });
  return {
    count: n,
    time: Float32Array.from(list, (r) => r.t),
    x: new Float32Array(n),
    y: new Float32Array(n),
    z: new Float32Array(n),
    personId: new Uint32Array(n),
    personLabels: ['ship'],
    timeSorted: true,
    attrs: [word('event', 'turret'), word('weapon', 'main_gun'), num('gunId', list.map(() => 0)), num('turretYaw', list.map((r) => r.yaw)), num('turretPitch', list.map(() => 0))],
  } as unknown as Dataset;
}

/** One mark on the ship: struck from ahead on the forward turret's front. */
function oneMark(): HitMarks {
  return {
    count: 1,
    time: Float64Array.of(1),
    person: new Int32Array(1),
    session: Int32Array.of(-1),
    local: Float32Array.of(12.1, 3, 0.5),
    normal: new Float32Array(3).fill(NaN),
    dir: Float32Array.of(-1, 0, 0),
    calibre: Float32Array.of(200),
    outcome: new Uint8Array(1),
    explosive: new Uint8Array(1),
    kill: new Uint8Array(1),
    body: Uint8Array.of(FireBody.Ship),
    look: new Uint8Array(1),
    turret: new Float32Array(3).fill(NaN),
    yawHit: new Float32Array(1).fill(NaN),
    hit: Int32Array.of(7),
    row: new Int32Array(1),
    vehicle: new Int32Array(1),
    vehicles: [{ figure: 'test-ship', marks: [0], done: false, asked: false }],
    joint: new Uint8Array(1),
    approx: new Uint8Array(1),
    part: new Uint8Array(1),
    persons: new Int32Array(0),
    start: new Int32Array(1),
    marks: new Int32Array(0),
    largest: new Float32Array(0),
    scale: 1,
    scaleAsked: true,
  };
}

describe('hit marks put on by the worker', () => {
  beforeAll(async () => {
    vi.stubGlobal('self', inside);
    vi.stubGlobal('Worker', HereWorker);
    await import('./markWorker');
  });
  afterAll(() => vi.unstubAllGlobals());

  it("turns a mark on a ship's turret with that turret, as without a worker", async () => {
    const { CATALOG } = await import('./catalog');
    const { HitMarkLayer, indexByUnit, placeOnFigure } = await import('./hitmarks');
    const { mountsOf, mountsSoon } = await import('./mounts');
    const { VertexBuffer } = await import('../race/geometry');
    CATALOG['test-ship'] = { domain: 'ship', cls: 'ship', build: ship } as unknown as (typeof CATALOG)[string];
    const m = oneMark();
    indexByUnit(m);
    expect(placeOnFigure(m, 0)).toBe(false);
    await vi.waitFor(() => expect(m.vehicles[0].done).toBe(true));
    const d = battle();
    mountsOf(d);
    const layer = new HitMarkLayer();
    const at = (t: number, eye: number[]) => {
      layer.build(
        m,
        {
          t, seconds: Infinity, float: false, session: -1, eye, pixelSize: () => 0.001, units: 1, markScale: 1, dataset: d,
          poseOf: (_p, _b, o) => {
            Object.assign(o, { x: 0, y: 0, z: 0, scale: 1, row: 0, kind: 'test-ship', real: true });
            o.f[0] = 1; o.f[1] = 0; o.f[2] = 0;
            o.u[0] = 0; o.u[1] = 1; o.u[2] = 0;
            return true;
          },
        },
        new VertexBuffer(),
      );
      return Array.from(layer.drawn.xyz.subarray(0, layer.drawn.count * 3));
    };
    await vi.waitFor(() => expect(mountsSoon(d)).not.toBeNull());
    const [x0, , z0] = at(1e-3 + 1, [100, 3, 100]);
    // Half way: an eighth of a turn; then a quarter to the right: the front looks to the right, z.
    expect(x0).toBeGreaterThan(11);
    expect(z0).toBeGreaterThan(1);
    const [x1, , z1] = at(3, [0, 3, 200]);
    expect(z1).toBeCloseTo(2, 1);
    expect(x1).toBeCloseTo(9.5, 1);
  });

  it('asks again for marks whose answer was dropped with another match, once their data is back', async () => {
    const { HitMarkLayer, placeOnFigure } = await import('./hitmarks');
    const m = oneMark();
    expect(placeOnFigure(m, 0)).toBe(false);
    new HitMarkLayer().release();
    await new Promise((r) => setTimeout(r, 200));
    expect(m.vehicles[0].done).toBe(false);
    expect(placeOnFigure(m, 0)).toBe(false);
    await vi.waitFor(() => expect(m.vehicles[0].done).toBe(true));
  });
});
