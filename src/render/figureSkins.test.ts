import { afterEach, describe, expect, it } from 'vitest';
import { FIGURE_SKIN_BUDGET, FigureSkins, figureSkinsState, setFigureSkinBudget, setSkinBuilder } from './figureSkins';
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

/** An atlas as the worker hands it back: its levels, full size first. */
function answer(r: SkinRef) {
  const levels: Uint8Array[] = [];
  for (let l = 0; l < SKIN_LEVELS; l++) levels.push(new Uint8Array(Math.max(1, r.w >> l) * Math.max(1, r.h >> l) * 4));
  return Promise.resolve({ id: 0, w: r.w, h: r.h, levels });
}

const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  setSkinBuilder(null);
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
});
