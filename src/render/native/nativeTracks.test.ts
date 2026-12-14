/**
 * The native GPU tracks across a new dataset of the same rows (the sides lined up anew): the store
 * whole in the viewport stays drawn while the next one goes over, so the units never go for those
 * frames (`tools/check-figure-flicker.mjs` caught 20 frames without figures in the app).
 */
import { describe, expect, it } from 'vitest';
import type { Dataset } from '../../state/types';
import { gpuTrackStore, type GpuTrackStore } from '../gpuTracks/store';
import type { FrameParams, GpuTracksParams } from '../types';
import type { PacketWriter } from './framePacket';
import { NativeTracks } from './nativeTracks';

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
