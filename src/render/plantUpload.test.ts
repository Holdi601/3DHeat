/** The placed shapes of an arriving level: in slabs, a few megabytes a frame, and drawn from them as from one buffer. */
import { beforeAll, describe, expect, it } from 'vitest';
import { buildPlants, layoutBytes, PLANT_FLOATS, PLANT_FRAME_BYTES, PLANT_SPAN, plantLayout, plantPlacement, plantShapes, plantShapeSteps, slabCorners, slabOfIndex, type LevelPlants, type PlantShape } from './plants';
import { plantEdges, type PlantEdges } from './plantEdges';
import { GpuPlants } from './webgpu/plants';
import { warmPrograms } from './webgl2/glutil';
import { GlPlants } from './webgl2/plants';

/** `n` corners in triangles, every number told apart by `seed`. */
function shape(n: number, seed: number, tex = false): PlantShape {
  const vertices = new Float32Array(n * 6);
  for (let i = 0; i < vertices.length; i++) vertices[i] = seed + (i % 1000);
  return {
    vertices,
    colours: new Float32Array(n * 3).fill(seed),
    indices: Uint32Array.from({ length: n - (n % 3) }, (_, i) => n - 1 - i),
    ...(tex ? { uvs: new Float32Array(n * 2).fill(seed), tiles: new Uint16Array(n).fill(seed) } : {}),
  };
}

function town(sizes: number[]): LevelPlants {
  const trees = new Float32Array(sizes.length * PLANT_FLOATS);
  sizes.forEach((_, i) => plantPlacement(trees, i * PLANT_FLOATS, i * 10, 0, 0, 1, 0));
  const p = buildPlants(sizes.map((n, i) => ({ name: `k${i}`, height: 5, lods: [shape(n, i + 1, i % 2 === 1)], structure: true })), trees, Uint16Array.from(sizes, (_, i) => i));
  p.tileRects = new Float32Array(4 * (sizes.length + 1));
  return p;
}

/** The slabs written out, each its own arrays. */
function filled(p: LevelPlants, most: number) {
  const l = plantLayout(p, most);
  const slabs: { v: Float32Array; c: Float32Array; uv: Float32Array; t: Uint32Array; i: Uint32Array }[] = [];
  const steps: number[] = [];
  const it = plantShapeSteps(l, {
    slab: (k, s) => {
      expect(k).toBe(slabs.length);
      slabs.push({ v: new Float32Array(s.corners * 6), c: new Float32Array(s.corners * 3), uv: new Float32Array(s.corners * 2), t: new Uint32Array(s.corners), i: new Uint32Array(s.indices) });
    },
    corners: (k, at, v, c, uv, t) => {
      slabs[k].v.set(v, at * 6);
      slabs[k].c.set(c, at * 3);
      slabs[k].uv.set(uv!, at * 2);
      slabs[k].t.set(t!, at);
    },
    indices: (k, at, d) => slabs[k].i.set(d, at),
  });
  for (let s = it.next(); !s.done; s = it.next()) steps.push(s.value);
  return { l, slabs, steps };
}

describe('the placed shapes in slabs', () => {
  const p = town([900, 50_000, 30, 70_000, 9, 3000]);
  const one = plantShapes(p);

  it('hold what the one buffer holds, every pair in one slab, its corners numbered from the slab\'s first', () => {
    const { l, slabs } = filled(p, 52_000);
    expect(l.slabs.map((s) => s.corners)).toEqual([50_930, 70_000, 3009]);
    expect([...l.spans]).toEqual([...one.spans]);
    for (let pair = 0; pair < l.slabAt.length; pair++) {
      const s = l.slabs[l.slabAt[pair]];
      const [first, solid] = l.spans.subarray(pair * PLANT_SPAN);
      const own = slabs[l.slabAt[pair]];
      for (const j of [0, 1, solid >> 1, solid - 1]) {
        const v = own.i[first - s.index + j];
        const w = one.indices[first + j];
        expect(v).toBe(w - s.corner);
        expect([...own.v.subarray(v * 6, v * 6 + 6), ...own.c.subarray(v * 3, v * 3 + 3), ...own.uv.subarray(v * 2, v * 2 + 2), own.t[v]]).toEqual([
          ...one.vertices.subarray(w * 6, w * 6 + 6), ...one.colours.subarray(w * 3, w * 3 + 3), ...one.uvs!.subarray(w * 2, w * 2 + 2), one.tiles![w],
        ]);
      }
    }
  });

  it('come in steps of a megabyte or two, all their bytes told', () => {
    const { l, steps } = filled(p, 52_000);
    expect(Math.max(...steps)).toBeLessThan(2 * 1024 * 1024);
    expect(steps.reduce((a, b) => a + b, 0)).toBe(layoutBytes(l));
  });

  it('edges and hidden runs, numbered over all shapes, are put into the slabs\' numbers; noughts stay', () => {
    const l = plantLayout(p, 52_000);
    const e = plantEdges(p) as PlantEdges;
    const there = slabCorners(l, e.indices);
    for (let pair = 0; pair < l.slabAt.length; pair++) {
      const [first, n] = e.spans.subarray(pair * 2);
      const c = l.slabs[l.slabAt[pair]].corner;
      expect(there.subarray(first, first + n).every((v, i) => v + c === e.indices[first + i])).toBe(true);
    }
    expect([...slabCorners(l, new Uint32Array([0, 60_000, 0]))]).toEqual([0, 60_000 - 50_930, 0]);
    l.slabs.forEach((s, k) => expect([slabOfIndex(l, s.index), slabOfIndex(l, s.index + s.indices - 1)]).toEqual([k, k]));
  });
});

/** 100 MB of shapes: what a frame writes of them, and what is left at the end. */
const BIG = Array.from({ length: 24 }, () => 90_000);

describe('an arriving level\'s shapes', () => {
  const p = town(BIG);
  beforeAll(() => {
    // Every step takes no time: only the bytes hold a frame back.
    performance.now = () => 0;
    for (const n of ['GPUBufferUsage', 'GPUColorWrite']) (globalThis as Record<string, unknown>)[n] ??= new Proxy({}, { get: () => 1 });
  });

  it('WebGPU: at most `PLANT_FRAME_BYTES` and a step a frame, every buffer full at the end', () => {
    const buffers: { size: number; wrote: number }[] = [];
    let frame = 0;
    const device = {
      createShaderModule: () => ({}),
      createRenderPipelineAsync: () => Promise.resolve({}),
      createBuffer: (d: { size: number }) => {
        const b = { size: d.size, wrote: 0, destroy: () => undefined };
        buffers.push(b);
        return b;
      },
      queue: {
        writeBuffer: (b: { wrote: number }, _at: number, d: ArrayBufferView | ArrayBuffer, _o?: number, n = d.byteLength) => {
          b.wrote += n;
          frame += n;
        },
      },
    };
    const g = new GpuPlants(device as unknown as GPUDevice, 'rgba8unorm', 'depth24plus', 'greater', {} as GPUBlendState);
    g.set(p);
    expect(frame).toBeLessThan(4096);
    let frames = 0;
    let most = 0;
    for (; frames < 500; frames++) {
      frame = 0;
      g.pump();
      if (!frame) break;
      most = Math.max(most, frame);
    }
    expect(most).toBeLessThan(PLANT_FRAME_BYTES + 2 * 1024 * 1024);
    expect(frames).toBeGreaterThan(5);
    expect(buffers.filter((b) => b.size > 64 && b.wrote !== b.size)).toEqual([]);
  });

  it('WebGL2: the same, then one slab\'s first draw a frame before anything is drawn', () => {
    let frame = 0;
    let draws = 0;
    const gl = new Proxy({} as Record<string, unknown>, {
      get: (_, k: string) => {
        if (k === 'bufferSubData') return (_t: number, _at: number, d: ArrayBufferView, _o = 0, n?: number) => void (frame += n ? n * 4 : d.byteLength);
        if (k === 'drawElementsInstanced') return () => void draws++;
        if (k === 'getProgramParameter' || k === 'getShaderParameter') return () => 1;
        return /^[A-Z_0-9]+$/.test(k) ? 1 : () => ({});
      },
    });
    const g = new GlPlants(gl as unknown as WebGL2RenderingContext, () => null);
    g.set(p);
    expect(frame).toBe(0);
    let most = 0;
    for (let i = 0; i < 500 && g.pending; i++) {
      frame = 0;
      g.pump();
      most = Math.max(most, frame);
    }
    expect(most).toBeLessThan(PLANT_FRAME_BYTES + 2 * 1024 * 1024);
    const slabs = plantLayout(p).slabs.length;
    expect(slabs).toBeGreaterThan(1);
    for (let i = 1; g.untouched; i++) {
      g.touch();
      expect(draws).toBe(i);
    }
    expect(draws).toBe(slabs);
  });

  it('WebGL2: its programs, started with the renderer, are not compiled when the level is there', () => {
    let made = 0;
    const gl = new Proxy({} as Record<string, unknown>, {
      get: (_, k: string) => (k === 'createProgram' ? () => ({ n: ++made }) : k === 'getProgramParameter' || k === 'getShaderParameter' ? () => 1 : /^[A-Z_0-9]+$/.test(k) ? 1 : () => ({})),
    }) as unknown as WebGL2RenderingContext;
    warmPrograms(gl, () => GlPlants.warm(gl));
    expect(made).toBe(3);
    new GlPlants(gl, () => null);
    expect(made).toBe(3);
  });
});
