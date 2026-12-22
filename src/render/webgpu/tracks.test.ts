import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { FigureMesh } from '../../figures/instances';
import { personMeshes } from '../gpuTracks/gpuLayout';
import { FLAG_PERSON, TRACK_U32, type GpuTrackStore } from '../gpuTracks/store';
import { GpuTracks, type GpuTracksFrame } from './tracks';

/** The WebGPU tracks' buffers on a made-up device: what is made, what goes, what is written. */
interface Buf {
  label: string;
  size: number;
  gone: boolean;
  destroy(): void;
}

function device() {
  const made: Buf[] = [];
  const written: { label: string; bytes: number }[] = [];
  const layout = { getBindGroupLayout: () => ({}) };
  const full = { now: false };
  const need = { now: 0 };
  const d = {
    limits: { maxStorageBufferBindingSize: 1 << 30 },
    createBuffer: (o: { label: string; size: number }): Buf => {
      const b: Buf = { label: o.label, size: o.size, gone: false, destroy: () => void (b.gone = true), mapAsync: async () => {}, getMappedRange: () => Uint32Array.of(need.now, 0, 0, 0).buffer, unmap: () => {} } as Buf;
      made.push(b);
      return b;
    },
    createBindGroup: (o: { entries: { resource: { buffer: Buf } }[] }) => {
      for (const e of o.entries) expect(e.resource.buffer.gone).toBe(false);
      return {};
    },
    createShaderModule: () => ({}),
    createComputePipelineAsync: async () => layout,
    createRenderPipelineAsync: async () => layout,
    pushErrorScope: () => {},
    popErrorScope: async () => (full.now ? { message: 'no memory' } : null),
    queue: { writeBuffer: (b: Buf, _at: number, _data: unknown, _from: number, bytes: number) => void written.push({ label: b.label, bytes }) },
  };
  return { d: d as unknown as GPUDevice, made, written, full, need };
}

function encoder() {
  let passes = 0;
  const pass = { setPipeline: () => {}, setBindGroup: () => {}, dispatchWorkgroups: () => {}, end: () => {} };
  return { e: { beginComputePass: () => (passes++, pass), copyBufferToBuffer: () => {}, clearBuffer: () => {} } as unknown as GPUCommandEncoder, passes: () => passes };
}

const mesh = (id: number) => ({ id, count: 3 }) as unknown as FigureMesh;

/** Two units; keys enough for more than one write. */
function store(): GpuTrackStore {
  const keys = 1 << 20;
  return { tracks: 2, trackData: new Uint32Array(2 * TRACK_U32 + 16), keysA: new Uint32Array(keys * 2), keysB: new Uint32Array(keys), keysAim: null, guns: null, events: null, keys, meshes: [mesh(1)], meshTracks: Uint32Array.of(2), units: 1 } as unknown as GpuTrackStore;
}

const frame = (s: GpuTrackStore): GpuTracksFrame =>
  ({ store: s, t: 0, viewProj: new Float32Array(16), camera: [0, 0, 0], focalPx: 800, orthoPx: 0, minPixels: 4, stale: 10, scale: 1, fullPx: 40, dartPx: 2, triangleBudget: 1e6, trailSeconds: 0 }) as unknown as GpuTracksFrame;

describe('WebGPU tracks', () => {
  beforeAll(() => {
    vi.stubGlobal('GPUBufferUsage', { STORAGE: 1, COPY_DST: 2, VERTEX: 4, INDIRECT: 8, UNIFORM: 16, MAP_READ: 32, COPY_SRC: 64 });
    vi.stubGlobal('GPUMapMode', { READ: 1 });
  });

  it('the trail buffer follows what the trails need: no fixed 128 MB, and a card without room keeps the one it has', async () => {
    const { d, made, need, full } = device();
    const t = await GpuTracks.create(d, 'rgba8unorm', 'depth32float');
    const a = store();
    const trails = () => made.filter((b) => b.label === 'track trails');
    const run = async (n: number) => {
      for (let i = 0; i < n; i++) {
        t.compute(encoder().e, frame(a));
        await new Promise((r) => setTimeout(r));
      }
    };
    for (let i = 0; i < 100 && (i === 0 || t.uploading); i++) t.compute(encoder().e, frame(a));
    expect(trails()).toHaveLength(1);
    expect(trails()[0].size).toBeLessThan(5e6);
    const bytes = t.bytes;
    need.now = 300_000;
    await run(6);
    // The new one is there before the old one goes.
    expect(trails().map((b) => [b.size, b.gone])).toEqual([[65536 * 32, true], [450_000 * 32, false]]);
    expect(t.bytes - bytes).toBe((450_000 - 65536) * 32);
    full.now = true;
    need.now = 1e6;
    await run(6);
    expect(trails()[1].gone).toBe(false);
    expect(trails().slice(2).every((b) => b.gone)).toBe(true);
    expect(trails()).toHaveLength(3);
  });

  it('people behind walls are drawn from the instances of the meshes people wear, every run of them, and only when asked for', async () => {
    const { d } = device();
    const t = await GpuTracks.create(d, 'rgba8unorm', 'depth32float');
    const s = { ...store(), meshes: [1, 2, 3, 4, 5].map(mesh), meshTracks: Uint32Array.of(0, 2, 2, 2, 1) } as unknown as GpuTrackStore;
    // Track 0 a person with full, coarse and far builds 1, 2 and 3; track 1 a vehicle with mesh 4.
    s.trackData[3] = 1 | (2 << 16);
    s.trackData[5] = FLAG_PERSON;
    s.trackData[6] = 3;
    s.trackData[TRACK_U32 + 3] = 4 | (4 << 16);
    s.trackData[TRACK_U32 + 6] = 4;
    expect(personMeshes(s)).toEqual([1, 2, 3]);
    const copied: number[] = [];
    const enc = () => Object.assign(encoder().e, { copyBufferToBuffer: (a: Buf, from: number, b: Buf) => void (b.label === 'track people draws' && a.label === 'track draws' && copied.push(from)) });
    const drawn: number[] = [];
    const pass = { setVertexBuffer: (_: number, b: Buf, at: number) => void (b.label === 'track instances' && drawn.push(at / 64)), drawIndirect: () => {} } as unknown as GPURenderPassEncoder;
    for (let i = 0; i < 100 && (i === 0 || t.uploading); i++) t.compute(enc(), frame(s));
    t.drawPeople(pass);
    expect([copied, drawn]).toEqual([[], []]);
    t.compute(enc(), { ...frame(s), people: true });
    t.drawPeople(pass);
    // The instance count of each of their draws, and where each run starts.
    expect(copied).toEqual([20, 36, 52]);
    expect(drawn).toEqual([0, 2, 4]);
  });

  // Models that come after the tracks are put into the store that is there: the keys, most of a gigabyte in a large
  // overlay, stay on the card; sent again, no unit was drawn until all of them were over.
  it('keep the keys on the card when models come late, and place every unit in the same frame', async () => {
    const { d, made, written } = device();
    const t = await GpuTracks.create(d, 'rgba8unorm', 'depth32float');
    const a = store();
    for (let i = 0; i < 100 && (i === 0 || t.uploading); i++) t.compute(encoder().e, frame(a));
    expect(t.uploading).toBe(false);
    const keys = made.filter((b) => /^track (keys|attitudes)/.test(b.label));
    expect(keys).toHaveLength(3);

    written.length = 0;
    const b: GpuTrackStore = { ...a, trackData: a.trackData.slice(), meshes: [...a.meshes, mesh(2)], meshTracks: Uint32Array.of(1, 1) };
    const e = encoder();
    t.compute(e.e, frame(b));
    expect(e.passes()).toBe(1);
    expect(written.filter((w) => /^track (keys|attitudes)/.test(w.label))).toHaveLength(0);
    expect(written.some((w) => w.label === 'tracks')).toBe(true);
    expect(keys.every((k) => !k.gone)).toBe(true);
    expect(made.filter((x) => x.label === 'tracks').map((x) => x.gone)).toEqual([true, false]);

    // Other rows: all anew, the old keys let go.
    t.compute(encoder().e, frame(store()));
    expect(keys.every((k) => k.gone)).toBe(true);
  });
});
