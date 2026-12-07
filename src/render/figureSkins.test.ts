import { afterEach, describe, expect, it } from 'vitest';
import { FIGURE_SKIN_BUDGET, FigureSkins, figureSkinsState, setFigureSkinBudget, setSkinBuilder, setSurfaceMaps, surfaceMapsDrawn, surfaceMapsFrame } from './figureSkins';
import { SKIN_LEVELS, skinBytes, type SkinRef } from '../figures/skinLayout';

const ref = (key: string, side = 64): SkinRef => ({ key, at: `/u/${key}`, tag: 't', w: side, h: side, cells: [] });

/** A fake GPU: textures made, rows written per frame, textures let go. */
function fakeGpu() {
  const log = { made: 0, gone: 0, frameBytes: 0 };
  const gpu = {
    create: (w: number, h: number, levels: number) => ({ id: ++log.made, w, h, levels }),
    write: (_t: unknown, _level: number, _y: number, _rows: number, data: Uint8Array) => {
      log.frameBytes += data.byteLength;
    },
    destroy: () => {
      log.gone++;
    },
  };
  return { gpu, log };
}

/** An atlas as the worker hands it back: its levels, full size first (and its surface atlas's, where it has one). */
function answer(r: SkinRef) {
  const make = (w: number, h: number) => {
    const levels: Uint8Array[] = [];
    for (let l = 0; l < SKIN_LEVELS; l++) levels.push(new Uint8Array(Math.max(1, w >> l) * Math.max(1, h >> l) * 4));
    return levels;
  };
  return Promise.resolve({ id: 0, w: r.w, h: r.h, levels: make(r.w, r.h), ...(r.surface ? { surface: make(r.w >> 1, r.h >> 1) } : {}) });
}

const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  setSkinBuilder(null);
  setSurfaceMaps(true);
  setFigureSkinBudget(FIGURE_SKIN_BUDGET);
});

describe('figure atlases on the GPU', () => {
  it('makes an atlas asked for, writes it within the frame budget, draws it once whole', async () => {
    setSkinBuilder(answer);
    const { gpu, log } = fakeGpu();
    const per = 4096;
    const s = new FigureSkins(gpu, per);
    const r = ref('a', 64);
    expect(s.get(r)).toBeNull();
    s.pump();
    await settle();
    let frames = 0;
    while (!s.get(r) && frames < 100) {
      log.frameBytes = 0;
      s.pump();
      // No frame writes more than its budget (one row more at most, when a row is wider than what is left).
      expect(log.frameBytes).toBeLessThanOrEqual(per + 64 * 4);
      frames++;
    }
    expect(s.get(r)).not.toBeNull();
    expect(frames).toBeGreaterThan(skinBytes(64, 64) / (per + 256) - 1);
    expect(log.made).toBe(1);
    expect(s.busy).toBe(false);
    expect(figureSkinsState().ready).toBeGreaterThanOrEqual(1);
    s.dispose();
    expect(log.gone).toBe(1);
  });

  it('keeps within the budget: atlases idle longest go first, one drawn lately never goes for another', async () => {
    setSkinBuilder(answer);
    const one = skinBytes(64, 64);
    setFigureSkinBudget(one * 2);
    const { gpu, log } = fakeGpu();
    const s = new FigureSkins(gpu, 1 << 30);
    const ready = async (r: SkinRef) => {
      s.get(r);
      s.pump();
      await settle();
      s.get(r);
      s.pump();
      return s.get(r);
    };
    expect(await ready(ref('a'))).not.toBeNull();
    expect(await ready(ref('b'))).not.toBeNull();
    // A third while both were drawn this frame: it waits.
    s.get(ref('a'));
    s.get(ref('b'));
    s.get(ref('c'));
    s.pump();
    expect(s.state().waiting).toBe(1);
    // 'a' drawn on, 'b' left idle: after a while 'b' goes for 'c'.
    for (let f = 0; f < 130; f++) {
      s.get(ref('a'));
      s.get(ref('c'));
      s.pump();
    }
    await settle();
    s.get(ref('a'));
    s.get(ref('c'));
    s.pump();
    expect(s.get(ref('c'))).not.toBeNull();
    expect(s.get(ref('a'))).not.toBeNull();
    expect(log.gone).toBe(1);
    expect(s.bytes).toBeLessThanOrEqual(one * 2);
    s.dispose();
  });

  it('never asks again for an atlas that could not be made', async () => {
    let asked = 0;
    setSkinBuilder(() => {
      asked++;
      return Promise.resolve({ id: 0, error: 'no image' });
    });
    const { gpu } = fakeGpu();
    const s = new FigureSkins(gpu, 1 << 20);
    const r = ref('broken');
    s.get(r);
    s.pump();
    await settle();
    for (let f = 0; f < 5; f++) {
      expect(s.get(r)).toBeNull();
      s.pump();
    }
    expect(asked).toBe(1);
    expect(s.bytes).toBe(0);
    s.dispose();
  });

  it('makes a surface atlas with its atlas, counts it, writes it after it; none where surface maps are off', async () => {
    setSkinBuilder(answer);
    const made: [number, number, { w: number; h: number } | null][] = [];
    const layers: number[] = [];
    const gpu = {
      create: (w: number, h: number, _levels: number, surf: { w: number; h: number } | null) => {
        made.push([w, h, surf]);
        return {};
      },
      write: (_t: unknown, _level: number, _y: number, _rows: number, _data: Uint8Array, layer: 0 | 1) => {
        layers.push(layer);
      },
      destroy: () => {},
    };
    const s = new FigureSkins(gpu, 1 << 20);
    const r: SkinRef = { ...ref('maps', 64), surface: true };
    s.get(r);
    s.pump();
    await settle();
    for (let f = 0; f < 5 && !s.get(r); f++) s.pump();
    expect(s.get(r)).not.toBeNull();
    expect(made).toEqual([[64, 64, { w: 32, h: 32 }]]);
    // Every level of the atlas, then every level of the surface atlas.
    expect(layers.indexOf(1)).toBeGreaterThan(layers.lastIndexOf(0));
    expect(s.bytes).toBe(skinBytes(64, 64) + skinBytes(32, 32));
    expect(figureSkinsState().surfaceMb).toBeCloseTo(skinBytes(32, 32) / 1e6, 1);
    s.dispose();
    // Off: the same model's atlas without it (a key of its own).
    setSurfaceMaps(false);
    made.length = 0;
    const t = new FigureSkins(gpu, 1 << 20);
    t.get(r);
    t.pump();
    await settle();
    for (let f = 0; f < 5 && !t.get(r); f++) t.pump();
    expect(made).toEqual([[64, 64, null]]);
    t.dispose();
  });

  it('stops drawing surface maps while frames run late, and starts again only after a while on time', () => {
    expect(surfaceMapsDrawn()).toBe(true);
    surfaceMapsFrame(25, 0);
    expect(surfaceMapsDrawn()).toBe(false);
    surfaceMapsFrame(15, 100);
    surfaceMapsFrame(15, 3000);
    expect(surfaceMapsDrawn()).toBe(false);
    surfaceMapsFrame(17, 3100);
    surfaceMapsFrame(15, 4000);
    surfaceMapsFrame(15, 8000);
    expect(surfaceMapsDrawn()).toBe(false);
    surfaceMapsFrame(15, 9100);
    expect(surfaceMapsDrawn()).toBe(true);
  });
});
