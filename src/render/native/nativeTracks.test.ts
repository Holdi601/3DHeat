/**
 * The native GPU tracks across a new dataset of the same rows (the sides lined up anew): the store
 * whole in the viewport stays drawn while the next one goes over, so the units never go for those
 * frames (`tools/check-figure-flicker.mjs` caught 20 frames without figures in the app).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Dataset } from '../../state/types';
import { gpuTrackStore, type GpuTrackStore } from '../gpuTracks/store';
import type { FrameParams, GpuTracksParams } from '../types';
import type { PacketWriter } from './framePacket';
import { useHandover, waitAfter } from '../../data/handover';
import { MESH_GUNS, MESH_PEOPLE, meshWords, NativeTracks } from './nativeTracks';
import { DART_IDS, nativeMeshId } from './framePacket';

const PERSONS = 6;

function dataset(): Dataset {
  const t: number[] = [];
  const p: number[] = [];
  const x: number[] = [];
  for (let k = 0; k < 400; k++)
    for (let q = 0; q < PERSONS; q++) {
      t.push(k * 0.25);
      p.push(q);
      x.push(q * 30 + k);
    }
  const n = t.length;
  return {
    id: 'flicker',
    name: 'flicker',
    count: n,
    px: Float32Array.from(x),
    py: new Float32Array(n),
    pz: Float32Array.from(p, (q) => q * 10),
    time: Float32Array.from(t),
    personId: Uint32Array.from(p),
    personLabels: Array.from({ length: PERSONS }, (_, q) => `u${q}`),
    personShared: new Uint8Array(PERSONS),
    personTeam: Uint16Array.from({ length: PERSONS }, (_, q) => q % 2),
    personSlot: null,
    teamSizes: null,
    sessionId: null,
    lifetime: null,
    yaw: new Float32Array(n),
    pitch: new Float32Array(n),
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 600, maxY: 10, maxZ: 60 },
    timeRange: [0, t[n - 1]],
    attrs: [],
    warnings: [],
  } as unknown as Dataset;
}

/** The sections a frame wrote: each one's words, the store's id first. */
function recorder() {
  const sections: number[][] = [];
  let cur: number[] | null = null;
  const w = {
    open: () => (cur = []),
    word: (v: number) => cur!.push(v),
    words: (a: ArrayLike<number>, n?: number) => {
      for (let i = 0; i < (n ?? a.length); i++) cur!.push(a[i]);
    },
    float: (v: number) => cur!.push(v),
    reserveFloats: (n: number) => new Float32Array(n),
    close: () => (sections.push(cur!), (cur = null)),
  };
  return { w: w as unknown as PacketWriter, sections };
}

function params(store: GpuTrackStore): FrameParams {
  const g: GpuTracksParams = { store, t: 20, focalPx: 800, orthoPx: 0, minPixels: 4, stale: 10, scale: 1, fullPx: 40, dartPx: 2, triangleBudget: 40_000_000, trailSeconds: 0 };
  return { gpuTracks: g, viewProj: new Float32Array(16), cameraPos: [0, 0, 0] } as unknown as FrameParams;
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('native GPU tracks across a new dataset', () => {
  // A frame sends slices for SLICE_MS of the page's clock: on a loaded CI runner the store went over in two frames
  // instead of one, and the tests that count frames failed now and then (c711c56df). They are about frames, not time:
  // the clock stands still in them; the one test of slow frames below lets it run.
  beforeEach(() => {
    vi.spyOn(performance, 'now').mockReturnValue(1000);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the whole store drawn until the next one is whole, then lets it go', async () => {
    const sent: number[][] = [];
    const tracks = new NativeTracks(async (b) => {
      const u = new Uint32Array(b.buffer, b.byteOffset, 2);
      sent.push([u[0], u[1]]);
    });
    const meshFor = () => true;
    const d = dataset();
    const a = gpuTrackStore(d, { maxKeys: 1 << 20 })!;
    expect(a).toBeTruthy();
    // The first store: nothing drawn until all of it is over.
    let r = recorder();
    tracks.write(r.w, params(a), meshFor, false);
    expect(r.sections).toHaveLength(0);
    await settle();
    r = recorder();
    tracks.write(r.w, params(a), meshFor, false);
    expect(r.sections).toHaveLength(1);
    const idA = r.sections[0][0];

    // A new dataset of the same rows: the store is not let go.
    tracks.reset();
    await settle();
    expect(sent.filter(([k, id]) => k === 2 && id === idA)).toHaveLength(0);
    // The engine still places from the store it had (the new one is being built): drawn.
    r = recorder();
    tracks.write(r.w, params(a), meshFor, false);
    expect(r.sections.map((s) => s[0])).toEqual([idA]);

    // The new store goes over: the held one is drawn meanwhile.
    const b = gpuTrackStore({ ...d }, { maxKeys: 1 << 20 })!;
    r = recorder();
    tracks.write(r.w, params(b), meshFor, false);
    expect(r.sections.map((s) => s[0])).toEqual([idA]);
    await settle();
    // Whole: the new one drawn, the held one let go.
    r = recorder();
    tracks.write(r.w, params(b), meshFor, false);
    const idB = r.sections[0][0];
    expect(idB).not.toBe(idA);
    await settle();
    expect(sent.filter(([k, id]) => k === 2 && id === idA)).toHaveLength(1);
  });

  it('keeps the store drawn while the same one with models that came late goes over', async () => {
    const tracks = new NativeTracks(async () => {});
    const a = gpuTrackStore(dataset(), { maxKeys: 1 << 20 })!;
    const drawn = (s: GpuTrackStore) => {
      const r = recorder();
      tracks.write(r.w, params(s), () => true, false);
      return r.sections.map((x) => x[0]);
    };
    drawn(a);
    await settle();
    const [idA] = drawn(a);
    // No new dataset in between: the engine simply hands over the store with more meshes.
    const b = { ...a, trackData: a.trackData.slice(), meshes: [...a.meshes, a.meshes[0]], meshTracks: Uint32Array.from([...a.meshTracks, 1]) };
    expect(drawn(b)).toEqual([idA]);
    await settle();
    const [idB] = drawn(b);
    expect(idB).toBeTruthy();
    expect(idB).not.toBe(idA);
  });

  it('keeps the store drawn in every frame while models that came late go over in frames slower than a slice', async () => {
    // Each read of the clock 5 ms on: a frame sends one slice only, the stores take several frames each.
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 5));
    const tracks = new NativeTracks(async () => {});
    const a = gpuTrackStore(dataset(), { maxKeys: 1 << 20 })!;
    const drawn = (s: GpuTrackStore) => {
      const r = recorder();
      tracks.write(r.w, params(s), () => true, false);
      return r.sections.map((x) => x[0]);
    };
    let idA: number | undefined;
    for (let i = 0; i < 50 && idA === undefined; i++) {
      idA = drawn(a)[0];
      await settle();
    }
    expect(idA).toBeTruthy();
    const b = { ...a, trackData: a.trackData.slice(), meshes: [...a.meshes, a.meshes[0]], meshTracks: Uint32Array.from([...a.meshTracks, 1]) };
    let idB = idA;
    for (let i = 0; i < 50 && idB === idA; i++) {
      const ids = drawn(b);
      expect(ids).toHaveLength(1);
      idB = ids[0];
      await settle();
    }
    expect(idB).not.toBe(idA);
    expect(tracks.frames.undrawn).toBe(0);
  });

  it('draws units in every frame while models come late, one store after another before the last is over', async () => {
    // 43 War Thunder battles: models came every 2 s for minutes, each a new store while the one before was still going over.
    const waiting: Array<() => void> = [];
    const tracks = new NativeTracks(() => new Promise<void>((r) => waiting.push(r)));
    const go = async () => {
      while (waiting.length) waiting.shift()!();
      await settle();
    };
    let s = gpuTrackStore(dataset(), { maxKeys: 1 << 20 })!;
    const frame = (x: GpuTrackStore) => {
      const r = recorder();
      tracks.write(r.w, params(x), () => true, false);
      return r.sections.length;
    };
    // The first store: not drawn until it is over (the load's wait, not flicker).
    expect(frame(s)).toBe(0);
    for (let i = 0; i < 20 && frame(s) === 0; i++) await go();
    expect(frame(s)).toBe(1);
    expect(tracks.frames.beforeFirst).toBeGreaterThan(0);
    for (let fill = 0; fill < 6; fill++) {
      s = { ...s, trackData: s.trackData.slice(), meshes: [...s.meshes, s.meshes[0]], meshTracks: Uint32Array.from([...s.meshTracks, 1]) };
      // A few frames of it going over (the app taking its messages now and then), then the next fill comes.
      for (let f = 0; f < 3; f++) {
        expect(frame(s)).toBe(1);
        if (f === 1) await go();
      }
    }
    for (let i = 0; i < 20; i++) {
      expect(frame(s)).toBe(1);
      await go();
    }
    expect(tracks.frames.undrawn).toBe(0);
    expect(tracks.frames.held).toBeGreaterThan(0);
  });

  it('draws a store on while its table goes again in place, recoloured', async () => {
    // The table of the store drawn sent again (`sameKeys`): no unit was drawn until it was over (43 War Thunder battles).
    const waiting: Array<() => void> = [];
    const tracks = new NativeTracks(() => new Promise<void>((r) => waiting.push(r)));
    const go = async () => {
      while (waiting.length) waiting.shift()!();
      await settle();
    };
    const s = gpuTrackStore(dataset(), { maxKeys: 1 << 20 })!;
    const frame = (x: GpuTrackStore) => {
      const r = recorder();
      tracks.write(r.w, params(x), () => true, false);
      return r.sections.length;
    };
    for (let i = 0; i < 20 && frame(s) === 0; i++) await go();
    expect(frame(s)).toBe(1);
    const recoloured = { ...s, trackData: s.trackData.slice() };
    for (let f = 0; f < 6; f++) {
      expect(frame(recoloured)).toBe(1);
      if (f % 2) await go();
    }
    expect(tracks.frames.undrawn).toBe(0);
    expect(tracks.undrawnWhy).toEqual({});
  });

  it('sends the table and mesh list again for models that came late, never the keys', async () => {
    const sent: Uint32Array[] = [];
    const tracks = new NativeTracks(async (m) => {
      sent.push(new Uint32Array(m.slice(0, Math.min(m.byteLength, 128) & ~3).buffer));
    });
    const a = gpuTrackStore(dataset(), { maxKeys: 1 << 20 })!;
    const frame = (s: GpuTrackStore) => {
      const r = recorder();
      tracks.write(r.w, params(s), () => true, false);
      return r.sections.map((x) => x[0]);
    };
    frame(a);
    await settle();
    const [idA] = frame(a);
    sent.length = 0;
    const b = { ...a, trackData: a.trackData.slice(), meshes: [...a.meshes, a.meshes[0]], meshTracks: Uint32Array.from([...a.meshTracks, 1]) };
    // The one drawn stays drawn while the new table goes over.
    expect(frame(b)).toEqual([idA]);
    await settle();
    const [idB] = frame(b);
    expect(idB).not.toBe(idA);
    const kinds = sent.map((u) => u[0]);
    const retable = sent.find((u) => u[0] === 4)!;
    expect(retable).toBeTruthy();
    expect(kinds).not.toContain(0);
    // Its sizes: the table and the marks' colours only; and the store whose keys it keeps.
    expect(retable[5]).toBe(a.trackData.byteLength);
    expect([retable[6], retable[7], retable[8], retable[9], retable[11], retable[12]]).toEqual([0, 0, 0, 0, 0, 0]);
    expect(retable[13]).toBe(idA);
    // Slices only of the table (and colours): no key went again.
    const slices = sent.filter((u) => u[0] === 1);
    expect(slices.length).toBeGreaterThan(0);
    expect(slices.every((u) => u[2] === 0 || u[2] === 5)).toBe(true);
    // The one before let go once the new is drawn.
    await settle();
    expect(sent.some((u) => u[0] === 2 && u[1] === idA)).toBe(true);
    expect(tracks.retables).toBe(1);
    expect(tracks.frames.undrawn).toBe(0);
  });

  it('begins a store again when the page had no memory to send it, and draws the one before until then', async () => {
    const now = vi.spyOn(performance, 'now');
    let clock = 1000;
    now.mockImplementation(() => clock);
    try {
      const tracks = new NativeTracks(async () => {});
      const a = gpuTrackStore(dataset(), { maxKeys: 1 << 20 })!;
      const drawn = (s: GpuTrackStore) => {
        const r = recorder();
        tracks.write(r.w, params(s), () => true, false);
        return r.sections.map((x) => x[0]);
      };
      drawn(a);
      await settle();
      const [idA] = drawn(a);
      // The next store: its arrays cannot be put together, as in a page whose arrays are at their end.
      let full = true;
      // Other keys too (a store built whole again): its arrays go over whole.
      const b = { ...a, keysB: a.keysB.slice(), trackData: a.trackData.slice(), meshes: [...a.meshes, a.meshes[0]], meshTracks: Uint32Array.from([...a.meshTracks, 1]) };
      Object.defineProperty(b, 'guns', {
        get: () => {
          if (full) throw new RangeError('Array buffer allocation failed');
          return a.guns;
        },
      });
      for (let i = 0; i < 3; i++) {
        expect(drawn(b)).toEqual([idA]);
        await settle();
        clock += 16;
      }
      full = false;
      clock += waitAfter(1);
      expect(drawn(b)).toEqual([idA]);
      await settle();
      const [idB] = drawn(b);
      expect(idB).toBeTruthy();
      expect(idB).not.toBe(idA);
    } finally {
      now.mockRestore();
    }
  });

  /** The viewport's side: each store's buffers, put together from their slices. */
  function viewport() {
    const stores = new Map<number, { want: number[]; bufs: Uint8Array[]; got: number[] }>();
    const take = (b: Uint8Array) => {
      const u = new Uint32Array(b.slice(0, b.byteLength & ~3).buffer);
      if (u[0] === 0) {
        const want = [...u.subarray(5, 13)];
        stores.set(u[1], { want, bufs: want.map((n) => new Uint8Array(n)), got: want.map(() => 0) });
      } else if (u[0] === 1) {
        const s = stores.get(u[1])!;
        s.bufs[u[2]].set(b.subarray(16), u[3]);
        s.got[u[2]] += b.byteLength - 16;
      } else if (u[0] === 2) stores.delete(u[1]);
    };
    return { stores, take };
  }

  it('sends what the app did not take again, before anything after it, and says so with numbers', async () => {
    useHandover.setState({ waiting: {} });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const app = viewport();
    let calls = 0;
    const told: { count: number; bytes: number; tries: number }[] = [];
    // The begin message and the first slice are refused three times each.
    const tracks = new NativeTracks(
      async (b) => {
        told.push(...Object.values(useHandover.getState().waiting));
        if (calls++ < 6 && calls % 4 !== 0) throw new Error('the app did not take it');
        app.take(b);
      },
      null,
      () => 0,
      () => 0,
    );
    const a = gpuTrackStore(dataset(), { maxKeys: 1 << 20 })!;
    const drawn = () => {
      const r = recorder();
      tracks.write(r.w, params(a), () => true, false);
      return r.sections.length;
    };
    for (let i = 0; i < 50 && !drawn(); i++) await settle();
    expect(drawn()).toBe(1);
    const [s] = app.stores.values();
    expect(s.got).toEqual(s.want);
    expect(new Uint32Array(s.bufs[1].buffer)).toEqual(a.keysA.slice(0, s.want[1] / 4));
    expect(told.length).toBeGreaterThan(0);
    expect(told[0]).toMatchObject({ kind: 'units', count: a.tracks });
    expect(told[0].bytes).toBeGreaterThan(0);
    expect(useHandover.getState().waiting).toEqual({});
    warn.mockRestore();
  });

  it('goes on in smaller slices where the page had no memory for one, nothing left out', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const Real = Uint8Array;
    const app = viewport();
    const tracks = new NativeTracks(async (b) => app.take(b), null, () => 0, () => 0);
    const a = gpuTrackStore(dataset(), { maxKeys: 1 << 20 })!;
    // A page at the end of its memory: nothing over 20 kB is to be had for a while, slices of any size after that.
    let left = 2;
    vi.stubGlobal(
      'Uint8Array',
      class extends Real {
        constructor(...args: unknown[]) {
          if (typeof args[0] === 'number' && args[0] > 1000 && left-- > 0) throw new RangeError('Array buffer allocation failed');
          super(...(args as [number]));
        }
      },
    );
    try {
      let n = 0;
      const drawn = () => {
        const r = recorder();
        tracks.write(r.w, params(a), () => true, false);
        n += r.sections.length;
      };
      for (let i = 0; i < 50 && !n; i++) {
        drawn();
        await settle();
      }
      expect(n).toBeGreaterThan(0);
      expect(left).toBeLessThan(0);
      expect(app.stores.size).toBe(1);
      const [s] = app.stores.values();
      expect(s.got).toEqual(s.want);
      expect(new Uint32Array(s.bufs[1].buffer)).toEqual(a.keysA.slice(0, s.want[1] / 4));
      expect(new Uint32Array(s.bufs[3].buffer)).toEqual(a.keysB.slice(0, s.want[3] / 4));
    } finally {
      vi.unstubAllGlobals();
      warn.mockRestore();
    }
  });

  it('lets the held store go when the GPU no longer places the units', async () => {
    const sent: number[][] = [];
    const tracks = new NativeTracks(async (b) => {
      const u = new Uint32Array(b.buffer, b.byteOffset, 2);
      sent.push([u[0], u[1]]);
    });
    const a = gpuTrackStore(dataset(), { maxKeys: 1 << 20 })!;
    let r = recorder();
    tracks.write(r.w, params(a), () => true, false);
    await settle();
    r = recorder();
    tracks.write(r.w, params(a), () => true, false);
    const idA = r.sections[0][0];
    tracks.reset();
    r = recorder();
    tracks.write(r.w, { gpuTracks: null } as unknown as FrameParams, () => true, false);
    await settle();
    expect(r.sections).toHaveLength(0);
    expect(sent.filter(([k, id]) => k === 2 && id === idA)).toHaveLength(1);
  });

  it('lets a store go that never was whole', async () => {
    const sent: number[][] = [];
    const tracks = new NativeTracks(async (b) => {
      const u = new Uint32Array(b.buffer, b.byteOffset, 2);
      sent.push([u[0], u[1]]);
    });
    const a = gpuTrackStore(dataset(), { maxKeys: 1 << 20 })!;
    const r = recorder();
    tracks.write(r.w, params(a), () => true, false);
    tracks.reset();
    await settle();
    expect(sent.filter(([k]) => k === 2)).toHaveLength(1);
  });
});

/**
 * 2026-12-22: the people's flag rode in bit 30 of a mesh's id and the viewport took that bit off every id; the model
 * worker's meshes have ids from 1 << 30 (`store.ts`), so the viewport looked for them under other ids and in the app no
 * unit the graphics card placed was drawn (the update's figure gate: 37 pixels to the CPU's 30,000).
 */
describe('the meshes of a tracks store as the viewport reads them', () => {
  it('keeps every id whole and puts the flags in words of their own', () => {
    const worker = 2 ** 30;
    const w = meshWords([{ id: worker + 2 }, { id: -4 }, { id: 7, guns: true }, { id: worker, guns: true }], [0, 3]);
    // A dart's id (below 0) where no header of `viewport_mesh` is (`nativeMeshId`).
    expect(Array.from(w.subarray(0, 4))).toEqual([worker + 2, DART_IDS + 4, 7, worker]);
    expect(Array.from(w.subarray(4))).toEqual([MESH_PEOPLE, 0, MESH_GUNS, MESH_GUNS | MESH_PEOPLE]);
  });

  it('sends a begin message of the ids, their flags, the runs and the draws, the worker\'s ids as they are', async () => {
    const sent: Uint32Array[] = [];
    const tracks = new NativeTracks(async (b) => void sent.push(new Uint32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))));
    const a = gpuTrackStore(dataset(), { maxKeys: 1 << 20 })!;
    const s = { ...a, meshes: a.meshes.map((m, i) => ({ ...m, id: 2 ** 30 + i })) };
    tracks.write(recorder().w, params(s), () => true, false);
    await settle();
    const begin = sent.find((m) => m[0] === 0)!;
    expect(begin).toBeTruthy();
    const M = begin[3];
    expect(M).toBe(s.meshes.length);
    // The words `tracks.rs` reads: the head (kind, id, tracks, meshes, visibility words, eight arrays' sizes), the ids,
    // their flags, then each mesh's run (first, room) and its draw (four words), one more of each for the glyphs.
    const head = 5 + 8;
    expect(begin.length).toBe(head + 2 * M + (M + 1) * 2 + (M + 1) * 4);
    expect(Array.from(begin.subarray(head, head + M))).toEqual(s.meshes.map((m) => m.id));
    for (const f of begin.subarray(head + M, head + 2 * M)) expect(f & ~(MESH_GUNS | MESH_PEOPLE)).toBe(0);
  });

  it('gives the darts ids that are no header of the meshes\' channel and no flag of the frame\'s mesh words', () => {
    // `figures.rs`: every mesh let go, an atlas's slice, a mesh's atlas, rows of poses.
    const headers = [0xffffffff, 0xfffffffe, 0xfffffffd, 0xfffffffc];
    for (let d = 1; d <= 100; d++) {
      const id = nativeMeshId(-d);
      expect(headers).not.toContain(id);
      // Under `MESH_PART` (bit 30) and the look's atlas (bit 31), clear of the model worker's ids (from 1 << 30).
      expect(id).toBeLessThan(2 ** 30);
    }
    expect(nativeMeshId(7)).toBe(7);
    expect(nativeMeshId(2 ** 30 + 5)).toBe(2 ** 30 + 5);
  });
});
