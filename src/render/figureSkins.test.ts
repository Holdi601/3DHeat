import { afterEach, describe, expect, it } from 'vitest';
import { FigureSkins, figureSkinsState, setFigureSkinBudget, setSkinBuilder, setSurfaceMaps, surfaceMapsDrawn, surfaceMapsFrame } from './figureSkins';
import { noteSkinSize, SKIN_LEVELS, skinBytes, type SkinRef } from '../figures/skinLayout';
import { LAST_STEP, skinStepBytes } from './skinRoom';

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

const settle = () => new Promise((r) => setImmediate(r));

afterEach(() => {
  setSkinBuilder(null);
  setSurfaceMaps(true);
  setFigureSkinBudget(null);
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

  it('keeps within the budget: a third drawn makes the smaller ones smaller, none goes without; one no longer drawn goes for another', async () => {
    setSkinBuilder(answer);
    const one = skinBytes(64, 64);
    setFigureSkinBudget(one * 2.3);
    const { gpu, log } = fakeGpu();
    const s = new FigureSkins(gpu, 1 << 30);
    const [a, b, c] = [ref('a'), ref('b'), ref('c')];
    const once = new Set<SkinRef>();
    const run = async (drawn: [SkinRef, number][], frames: number) => {
      for (let f = 0; f < frames; f++) {
        for (const [r, px] of drawn) {
          noteSkinSize(r, px);
          // What was drawn from its atlas once is never drawn without it.
          if (s.get(r)) once.add(r);
          else expect(once.has(r)).toBe(false);
        }
        s.pump();
        expect(s.bytes).toBeLessThanOrEqual(one * 2.3 + one);
        await settle();
      }
      return drawn.map(([r]) => (s.get(r) as { w: number } | null)?.w);
    };
    expect(await run([[a, 400], [b, 300]], 5)).toEqual([64, 64]);
    const three = await run([[a, 400], [b, 300], [c, 5]], 700);
    expect(three[0]).toBe(64);
    expect(three.every((w) => w! >= 64 >> LAST_STEP)).toBe(true);
    expect(three[2]).toBeLessThan(64);
    expect(s.state()).toMatchObject({ ready: 3, waiting: 0 });
    expect(s.state().smaller).toBeGreaterThan(0);
    expect(s.bytes).toBeLessThanOrEqual(one * 2.3);
    // 'b' is drawn no more: it goes, and 'c' gets its full size.
    expect(await run([[a, 400], [c, 5]], 900)).toEqual([64, 64]);
    expect(s.has('b')).toBe(false);
    expect(s.state().smaller).toBe(0);
    s.dispose();
    expect(log.gone).toBe(log.made);
    expect(s.bytes).toBe(0);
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
    // A 60 Hz display's frames never get shorter than 16.7 ms: there the measured room says it.
    surfaceMapsFrame(25, 10_000);
    for (let t = 10_100; t < 20_000; t += 100) surfaceMapsFrame(16.7, t);
    expect(surfaceMapsDrawn()).toBe(false);
    for (let t = 20_000; t < 25_200; t += 100) surfaceMapsFrame(16.7, t, true);
    expect(surfaceMapsDrawn()).toBe(true);
  });
});

describe('atlases compressed on the card', () => {
  type Tex = { id: number; packed: boolean; got: number };
  function card(reads = true) {
    const made: Tex[] = [];
    const gone: Tex[] = [];
    const frame = { bytes: 0 };
    return {
      made,
      gone,
      frame,
      gpu: {
        packs: () => reads,
        create: (_w: number, _h: number, _l: number, _s: unknown, packed: boolean) => {
          const t = { id: made.length + 1, packed, got: 0 };
          made.push(t);
          return t;
        },
        write: (t: Tex, _level: number, y: number, _rows: number, data: Uint8Array) => {
          if (t.packed) expect(y % 4).toBe(0);
          t.got += data.byteLength;
          frame.bytes += data.byteLength;
        },
        destroy: (t: Tex) => void gone.push(t),
      },
    };
  }
  const packedAnswer = (r: SkinRef) => {
    const make = (w: number, h: number) => Array.from({ length: SKIN_LEVELS }, (_, l) => new Uint8Array(Math.ceil(Math.max(1, w >> l) / 4) * Math.ceil(Math.max(1, h >> l) / 4) * 16));
    return Promise.resolve({ id: 0, w: r.w, h: r.h, packed: true, levels: make(r.w, r.h), ...(r.surface ? { surface: make(r.w >> 1, r.h >> 1) } : {}) });
  };
  const run = async (s: FigureSkins<Tex>, r: SkinRef, frames = 60, each?: (t: Tex | null) => void) => {
    for (let i = 0; i < frames; i++) {
      s.get(r);
      s.pump();
      each?.(s.get(r));
      await settle();
    }
    return s.get(r);
  };

  it('is drawn as it is first, then the compressed one, never nothing between and never a frame over its bytes', async () => {
    const asks: unknown[] = [];
    setSkinBuilder((r, packed) => {
      asks.push(packed);
      return packed === 'make' ? packedAnswer(r) : answer(r);
    });
    const c = card();
    const s = new FigureSkins(c.gpu, 1024);
    const r = { ...ref('swap', 64), surface: true };
    const seen: (boolean | null)[] = [];
    await run(s, r, 80, (t) => {
      expect(c.frame.bytes).toBeLessThanOrEqual(1024 + 256);
      c.frame.bytes = 0;
      if (t) expect(t.got).toBe(t.packed ? skinStepBytes(r, true) : skinBytes(64, 64) + skinBytes(32, 32));
      const now = t ? t.packed : null;
      if (now !== seen[seen.length - 1] || !seen.length) seen.push(now);
    });
    expect(seen).toEqual([null, false, true]);
    expect(asks).toEqual(['ready', 'make']);
    expect(c.gone).toEqual([c.made[0]]);
    expect(s.bytes).toBe(skinStepBytes(r, true));
    expect(s.bytes).toBeLessThan((skinBytes(64, 64) + skinBytes(32, 32)) / 3);
    s.dispose();
    expect(s.bytes).toBe(0);
    expect(c.gone.length).toBe(2);
  });

  it('kept from before comes compressed at once', async () => {
    setSkinBuilder(packedAnswer);
    const c = card();
    const s = new FigureSkins(c.gpu, 1 << 20);
    const r = ref('kept', 64);
    expect((await run(s, r, 5))?.packed).toBe(true);
    expect(c.made.length).toBe(1);
    expect(s.bytes).toBe(skinStepBytes(r, true));
    s.dispose();
  });

  it('stays as it is on a card without BC7, at an odd size, and where it could not be compressed', async () => {
    const asks: unknown[] = [];
    setSkinBuilder((r, packed) => {
      asks.push(packed);
      return packed === 'make' ? Promise.resolve({ id: 0, error: 'none' }) : answer(r);
    });
    for (const [reads, side, want] of [[false, 64, [undefined]], [true, 66, [undefined]], [true, 64, ['ready', 'make']]] as const) {
      asks.length = 0;
      const c = card(reads);
      const s = new FigureSkins(c.gpu, 1 << 20);
      expect((await run(s, ref(`as-is-${reads}-${side}`, side), 10))?.packed).toBe(false);
      expect(asks).toEqual(want);
      expect(c.gone).toEqual([]);
      s.dispose();
    }
  });

  it('gives the budget back: all fit at full size once they are compressed', async () => {
    setSkinBuilder((r, packed) => (packed === 'make' ? packedAnswer(r) : answer(r)));
    setFigureSkinBudget(skinBytes(64, 64) * 2);
    const c = card();
    const s = new FigureSkins(c.gpu, 1 << 20);
    const all = ['a', 'b', 'c', 'd', 'e'].map((k) => ref(`many-${k}`, 64));
    for (let i = 0; i < 900; i++) {
      for (const r of all) s.get(r);
      s.pump();
      await settle();
    }
    expect(all.map((r) => s.get(r)?.packed)).toEqual([true, true, true, true, true]);
    expect(s.state()).toMatchObject({ ready: 5, packed: 5, smaller: 0 });
    expect(s.bytes).toBe(5 * skinStepBytes(all[0], true));
    s.dispose();
  });
});
